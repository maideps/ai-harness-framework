# Architecture

## Layer Model

The framework has two architecture concerns:

1. **Harness architecture** in this repository — the instruction, state, verification, and observability surfaces that make the framework reusable.
2. **Application architecture** in adopting repositories — the layered product code structure that the harness will later enforce.

During bootstrap, a newly adopted repository primarily validates harness architecture. Once the adopting project adds source code, teams should extend `.harness/arch-rules.json` with product-layer checks.

```
┌─────────────────────────────────────────────┐
│               Presentation Layer             │
│  (UI, CLI, API endpoints — user-facing)     │
├─────────────────────────────────────────────┤
│               Application Layer              │
│  (Use cases, orchestration, workflows)       │
├─────────────────────────────────────────────┤
│                 Domain Layer                  │
│  (Business logic, entities, rules)           │
├─────────────────────────────────────────────┤
│             Infrastructure Layer             │
│  (Persistence, networking, external APIs)    │
└─────────────────────────────────────────────┘
```

## Harness Boundaries

- Root operating manual and state files live at the repository root so every session can discover them immediately.
- Verification entrypoints live in `init.sh`, `Makefile`, `package.json`, and `scripts/`.
- Policy and enforcement rules live under `.harness/`.
- Durable user-facing guidance lives in `README.md` and `docs/`.

These boundaries are enforced today by `make check` / `npm run check` and `make check-arch` / `npm run check-arch`. Verification layers report PASS, SKIP (not configured), or FAIL (stops the chain); only PASS counts as verified.

## Runner Consolidation

The canonical implementation of every harness operation lives in the Node runner `scripts/framework-check.mjs`. There is one runner, two thin surfaces (Makefile targets and npm scripts), and bash shims for compatibility:

- **Node runner** — `scripts/framework-check.mjs` implements all modes: verification layers (`lint`, `typecheck`, `test`, `build`, `e2e`), `run-layer`, `verify-chain`, `selftest`, `brief`, `progress-new`, `check-arch`, `verify-feature`, `add-feature`, `shape`, `clarify`, `activate`, `context-cost`, `evidence-check`, `check` (scoped to the change; the full chain is the `check-full` script), `lane-new`/`lane-list`/`lane-land`/`lane-drop`, `migrate-feature-state`, `session-trace`, `clean-state-check`, `hooks-install`/`hooks-uninstall` and the `pre-commit` mode their hook (`scripts/hooks/pre-commit`) runs, `setup`, `record-trail`, `manifest`, `quality`, `help`. The quality gates themselves live in `scripts/quality-gates.mjs` (config validation, metric extraction, the gate loop), which the runner imports. It is the only place the logic exists; every surface delegates to it.
- **Stack detection** — `scripts/stack-detect.mjs` is the single source of truth for "what kind of project is this". It detects the runtime (node, python, go, rust, jvm, dotnet, none) from manifest markers, the package manager for node stacks (npm, pnpm, yarn, bun), per-layer commands (including tool availability for Python), the install step, the verification chain, and the coverage preset for the quality gates (`resolveQualityPreset`). Python projects with `uv.lock` or `[tool.uv]` install with `uv sync` (`--locked` once `uv.lock` exists) and init.sh runs pytest and compileall through `uv run`; the layers pick the project runner (`uv run`, `poetry run` or the `.venv` interpreter, see docs/USAGE.md); other Python projects retain the interpreter-based commands. Other Python projects install with `poetry install` when `poetry.lock` exists, `pip install -e .` (`".[dev]"` only when a `dev` extra is declared) when `pyproject.toml` has a `[project]` table or `setup.py` exists, and otherwise `pip install -r` on `requirements.txt` and `requirements-dev.txt`. A `requirements.txt` makes the stack python only when `package.json` declares no dependencies. A `Pipfile`-only project is detected as python but has no install step yet; install its environment yourself. When pytest collects no tests (exit 5), the test layer and init.sh's chain report SKIP, not PASS. Node projects without declared dependencies skip installation; those with a lock file use a lock-preserving install command. For node, init.sh's chain runs the `check` script alone when one exists (it already runs every layer), and otherwise the `typecheck` (or `type-check`), `lint`, `test` and `build` scripts that exist. `init.sh` reports any lock file changed by installation, and `init.sh` and the verification layers both consume stack detection.
- **Makefile** — every target is a one-line delegation to the runner (`node scripts/framework-check.mjs <mode>`). Make is optional; nothing is implemented in make recipes anymore.
- **npm scripts** — `package.json` mirrors every make target 1:1 (`npm run check`, `npm run check-arch`, `npm run verify-feature -- <id>`, …). This is the make-free canonical path.
- **Command reference** — `docs/HARNESS.md` is generated from Makefile targets and npm scripts by `npm run harness-docs`; lint checks it against both sources and requires the README to link to it.
- **Bash shims** — `init.sh` and `scripts/check-arch.sh`, `verify-feature.sh`, `session-trace.sh`, `clean-state-check.sh` are thin `exec node …` wrappers kept for documented compatibility.

Layer resolution contract for node projects: the package.json script key is the layer command (`scripts.lint` = `eslint .`, `scripts.test` = `vitest`, …). `run-layer` executes that value directly with `node_modules/.bin` on PATH (matching npm's own behavior). A script value that delegates back to the runner (`run-layer`) is treated as unconfigured to prevent self-reference loops. Script values must be direct commands, not wrapper indirections — but a shell `&&` chain of two direct commands is a single script value and is fully supported, and is how `lint`/`typecheck`/`test`/`build` keep the harness's own self-check (`node scripts/framework-check.mjs <layer>`) once a product tool is added for the same layer (`node scripts/framework-check.mjs lint && eslint .`, USAGE.md's documented pattern, #25). Overwriting one of those four keys outright, instead of chaining, silently drops that layer's harness self-check from `npm run check` with nothing else (`check-arch` included) covering it; `node scripts/harness-audit.mjs` warns when that happens.

Stack precedence: product manifests win over the harness runtime. An adopter repo always contains the harness's own `package.json` (CORE), so detection checks product markers first — python, go, rust, jvm, dotnet — and falls back to `package.json` (node) only when none exist. A python project with the harness installed is therefore detected as python, and its layers resolve to ruff/pytest instead of being shadowed by the harness scripts. Toolchains that are absent resolve to SKIP with a reason (honest degradation) rather than failing.

The harness runtime is Node ≥ 18: any adopter running harness tooling (make targets, npm scripts, init.sh) needs Node regardless of their product stack — detection of python/go/rust/jvm/dotnet projects is about verifying the host project, not replacing the harness runtime.

## Worktree Lanes

Concurrent multi-agent work (D-017) is supported through git worktrees, not a lock or lease layer. Each lane is a sibling git worktree checked out on branch `lane/<feature-id>`:

- **`lane-new F=<id>`** — creates a sibling worktree (`../<repo>-lane-<id>`) on branch `lane/<id>` (new, from the current HEAD, or reused if it already exists), validates the feature's dependencies are already `passing`, refuses while another feature is `active` in HEAD's committed state (the lane would inherit it and break WIP=1), and marks it `active` in the lane's own `.harness/state/<id>.json` (uncommitted — the lane's first commit records it). When the harness sits in a subdirectory of the repository, the lane's state, `.env.lane` and `.env` go in the same subdirectory of the worktree.
- **`lane-list`** — lists local `lane/*` branches with the feature each claims, its state, and whether a worktree currently exists for it.
- **`lane-land F=<id>`** — run from the branch you want to merge into: refuses unless the lane branch's committed `.harness/state/<id>.json` marks the feature `passing`, then merges (`--no-ff`), removes the worktree, and deletes the branch.
- **`lane-drop F=<id>`** — removes a lane's worktree without merging; the branch is left intact. `git worktree remove` refuses on uncommitted or untracked changes by default, so abandoning a lane never silently discards work.
- **`lane-suggest`** (feat-021) — advisory only: lists every `planned` feature whose dependencies are already `passing` and that no `lane/*` branch has already claimed. Creates no worktree, writes no state, lands nothing — it exists so an agent can detect a parallelizable set and propose it (printing the exact `lane-new` commands) for a human to approve before anything runs. "Independent" here is dependency-graph safety only: each candidate already passed the same unmet-dependency gate `lane-new` enforces, so by construction none of them is blocked on another still-open candidate in the same set — it is not a guarantee that two candidates leave disjoint files untouched, since this framework does not track per-feature file scope. That residual risk is still a human's call at `lane-land` time.

Why no lock file: a git branch can only be checked out in one worktree at a time, so branch-checkout exclusivity already gives mutual exclusion on "who owns this feature" — a lease with a stale-claim reaper would just reimplement what git already guarantees. `git status` and the gitignored `.harness/traces/` are naturally worktree-scoped, so `clean-state-check` and session traces need no lane-awareness at all.

What lanes change: arch-002 (`arch:wip-contract`) is lane-aware — on a `lane/<feature-id>` branch, the sole active feature (if any) must be `<feature-id>`, catching drift where a lane's working copy activates a different feature than the one it's named for. This is a real, local check (derived from the current git branch), evaluated in both `check-arch` and Layer 2 (`npm run test`).

## Sharded Feature State

feat-011 (D-017) closed the gap the first cut of Worktree Lanes left open: `feature_list.json` declares what a feature is (id, name, behavior, verification, dependencies, layers) and changes rarely; each feature's mutable fields — `state`, `evidence` — live in their own file, `.harness/state/<feature-id>.json`. Two lanes landing two different features now touch two different files and merge conflict-free by construction, instead of racing to rewrite the same shared array.

- **Read** — `loadFeaturesWithState()` overlays each declared feature with its shard (missing shard = `{state: "planned", evidence: ""}`); every runtime consumer (WIP=1, dependency checks, `verify-feature`, session traces, `clean-state-check`, lane commands) reads through it.
- **Write** — `verify-feature` (via `recordFeaturePass`) writes only the passing feature's shard; its evidence string contains JSON with the timestamp, Git commit, dirty flag, `bound` (the commit holds exactly the verified code), `checksHash` (a fingerprint of the declared layers' label, command and `required`), and per-layer results (label, command, result, reported SKIP, duration, log path, and for a layer that declares `captures` the files it wrote this run, copied under `.harness/logs/<feature>/captures/` with their sha256 and size; a layer that declares captures and writes none fails, feat-044, D-057). The gate refuses uncommitted changes outside harness bookkeeping before any layer runs, and fails if a layer leaves new ones, unless `--allow-dirty` records `bound: false`; `typecheck` warns, and the dependency gate refuses, when a passing feature's `checksHash` no longer matches its declaration (feat-030, D-041). Each layer's output is kept in `.harness/logs/<feature>/<NN>-<label>.log`, a folder that ignores itself; a failing layer prints its last lines and that path (D-025). Harness files are written with LF on every OS, and `add-feature`, `activate` and a recorded pass refresh the generated `PROGRESS.md` dashboard. `feature_list.json` is never rewritten by the gate. Lane commands read/write shards inside the lane's own worktree or, for a landed branch, via `git show <branch>:.harness/state/<id>.json`.
- **Shape enforcement** — Layer 1b (`npm run typecheck`) rejects any `state`/`status`/`evidence` key left inline in `feature_list.json`, and validates every shard file: valid JSON, an allowed state, a real declared feature id (arch-006, `arch:sharded-state`). A stray shard with no matching declaration fails the same way a stray unclassified file fails arch-005.
- **Migration** — `npm run migrate-feature-state` moves a repo's inline `state`/`status`/`evidence` into shards and strips those keys from `feature_list.json`; idempotent, skips features that already have a shard.

Feature declarations can be configured with `npm run add-feature -- <id> <name> [--behavior <text>] [--verification <text>] [--depends a,b] [--layer label=cmd]`; repeated `--layer` options append verification layers to the standard three. Dependencies must name declared features and form no cycle; the feature-graph check names any cycle it finds. A feature ID names its state file, so it must start with a letter or digit and contain only letters, digits, `.`, `_` and `-`; `add-feature` and `typecheck` reject any other. If `.harness/manifest.json` defines `featureIdPattern` as a regular expression string, `add-feature` also validates IDs against it. The optional `lanePortBase` (an integer from 1024 to 65526, default 4100) sets where lane port blocks start; the blocks themselves are recorded in `harness-lane-ports.json` in the repository's common git directory, outside the tree (feat-057, D-067). The optional `startupTokenBudget` (a positive integer) caps the tokens `npm run context-cost` estimates an agent reads to start a session; lint fails above it, and `create-harness` leaves it out of a new project's manifest (feat-069, D-076). `npm run shape -- "<idea>"` is read-only: it lists the declared features and `DECISIONS.md` entries (at most 10 each) and tracked files (at most 20) that share the idea's main words, ranked within each list by how rare the matched words are there (the sum of log(N/df), so a word in every item counts for nothing and an item scoring zero is left out; feat-073), and the questions a new declaration must settle (feat-068). `npm run clarify -- <id>` prints a feature's clarify checklist and mechanical ambiguity flags; with `--record <file>` it stores the answers as `clarifications` in the feature's shard (a list of question, answer and source, or `none`), which `writeFeatureState` keeps through every later state write and `typecheck` validates (feat-054, D-064). `npm run activate -- <id>` checks WIP=1, dependency states, lane ownership and recorded clarifications (or `--skip-clarify`, recorded as `skipped`) before writing that feature's active state shard.

## Application Dependency Rules

Adopting projects should enforce the following layered rules once product code exists:

- Layers may only depend on layers below them
- Domain layer has zero external dependencies
- Infrastructure implements interfaces defined by domain
- Presentation never directly accesses infrastructure

## Reusability Contract (Seams)

The framework is reusable because its surfaces are classified. `.harness/manifest.json` is the machine-readable declaration of that classification; this section is its prose form. The classification rule of thumb: a file is **CORE** if it ships as-is and must not be edited; **TEMPLATE** if it ships as a skeleton adopters replace; **INSTANCE** if it never ships at all (project-owned state). Every tracked file is classified — the manifest's `templates` array lists the skeletons, `instance` lists this repo's own state, and arch-005 fails on any tracked file that is not classified (or exempted as product-owned via `productRoots`). Unlisted files under `docs/` default to product-owned, so adding project docs does not require a manifest edit. Explicit CORE, INSTANCE, TEMPLATE, optional-component, and `productRoots` claims still take precedence. Classification precedence: a specific INSTANCE, TEMPLATE, or optional-component claim overrides a directory-level CORE claim; a file claimed as both INSTANCE and TEMPLATE is an error.

- **CORE** — the reusable spine: `AGENTS.md`, `CLAUDE.md`, `Makefile`, `package.json`, `init.sh`, `scripts/`, `.harness/selftest/`, `templates/`, `.harness/manifest.json`, `.harness/arch-rules.json`. Same everywhere; changes here flow to every adopter through upgrades.
- **TEMPLATES** — adopter skeletons in `templates/`. Each manifest entry declares its destination: `{ "from": "templates/progress.md", "to": "PROGRESS.md" }` (copy-and-fill) or `"keep": true` (reference material that stays under `templates/` — sprint contract, evaluator rubric, clean-state checklist). Destinations must be declared INSTANCE and must not collide with CORE (enforced by arch-004). The `.gitattributes` skeleton normalizes text files to LF while retaining CRLF for Windows command scripts. The MIT license starter (`templates/LICENSE` → `LICENSE`) is copied at adoption, and the adopter-owned root `LICENSE` is preserved by upgrades. This includes `.nvmrc` (a project-owned Node pin seeded from `templates/nvmrc`) and the CI workflow skeleton (`templates/ci.yml` → `.github/workflows/ci.yml`), which installs the adopter's Node version and runs its optional setup, project check, and architecture check. When `create-harness` places it in a target that already holds a Python product, it adds an `actions/setup-python` step before the setup step (`.python-version` or 3.12); when that project uses uv, it also adds `astral-sh/setup-uv` before setup. The setup command then runs `uv sync` (`--locked` when `uv.lock` exists) for uv projects. It sets `CW_SKIP_ADOPTION_MATRIX` so the framework's adoption matrix remains exclusive to this repository's own CI; project-defined e2e scripts can still run. Adopters can edit `.nvmrc` without losing that value on upgrade. This repo's filled template destinations live as INSTANCE state. This repo additionally keeps a `.github/workflows/publish.yml` (tag or manual publish of the harness package to npm) — distribution infrastructure for the harness package itself, not an adopter surface, so it is declared product-owned via `productRoots` and ships nowhere.
- **INSTANCE** — this repo's own state: `feature_list.json`, `.harness/state/` (sharded per-feature state, feat-011), `PROGRESS.md` (generated current-state dashboard and session index), `progress/` (one note per session), `claude-progress.md`, `DECISIONS.md`, `session-handoff.md`, `LICENSE`, `README.md`, `.gitattributes`, `.gitignore`, `.nvmrc`, `package-lock.json`, `.claude/settings.json` (adopters get it from `templates/claude-settings.json`: deny rules for reading secrets, D-042), explicitly declared `docs/` surfaces, `.harness/trails/`, `.harness/reviews/` (fresh-context reviews, feat-066), `.harness/traces/.gitkeep`. Adopters receive empty skeletons from `templates/`, never this content. `docs/HARNESS.md` is generated for each adopter from its command surfaces.
- **PRODUCT-OWNED** — directories (or files) listed in `productRoots` (e.g. `src/`, `packages/`, a single workflow file); files under them are outside the harness contract and exempt from classification. Unlisted files under `docs/` are also product-owned by default, except when explicitly classified elsewhere. Adopters list other product code here; the harness repo itself uses it for repo-only distribution infrastructure and the agent-compliance evals in `evals/` (feat-033, D-044). `create-harness` gives a new adopter an empty list, so the harness repo's own entries never reach it (feat-027); `harness-upgrade` keeps whatever the adopter declared.
- **OPTIONAL COMPONENTS** — the multi-repo extension (`contracts/`, `tasks/`, `repositories/`, `scripts/verify-all`) the dev container (`.devcontainer/`, whose Node version and toolchain feature `create-harness` fills in when it places the file), and the MCP servers (`.mcp.json`, `.gemini/`). `create-harness` never places an optional component's templates by default (#24, D-031); adopters activate it with `node scripts/create-harness.mjs <dir> --with multi-repo`, which places the `templates/multi-repo/*` skeletons at their declared destinations and is safe to rerun later against an existing adopter. The optional verify-all check layer runs every `repositories/*/scripts/verify`, `verify.mjs`, or `verify.cjs` and aggregates results, SKIPping repositories without a supported verify script. Single-repo projects pass `check` without the component (the layer SKIPs when its files are absent), and once activated but still holding only the untouched `example` scaffold, `verify-all` exits with a reserved exit code (`SKIP_EXIT_CODE = 42` in `templates/multi-repo/verify-all.mjs`, matched by `scripts/framework-check.mjs`'s `runVerifyAll`) so that state is also reported as SKIP, never a silent pass. Its extensionless launcher dynamically imports an ESM module so it also works in adopters with `"type": "module"`. Template destinations may land on optional markers as well as INSTANCE surfaces. Neither `create-harness` nor `harness-upgrade` carries an optional component's files from the harness root's own `scripts/` (an adopter with the component activated holds `scripts/verify-all`): the upgrade refreshes them only in a target that already has them (D-063, #125).

Customization points (from the manifest):
- MUST edit: feature content, project docs, project arch rules.
- MAY edit: extra Makefile targets, package.json project scripts, init.sh stack verification, manifest `productRoots`.
- MUST NOT edit: `scripts/framework-check.mjs`, the manifest classification itself, PASS/SKIP/FAIL semantics, the feature state machine and WIP=1 contract.

Every reuse guarantee (upgrade survival, adoption tests, copy vs npx distribution) derives from this classification. Any future change to the repository layout must update the manifest and this section in the same commit.

After adoption, `harness-upgrade --scripts-only` reads the manifest for validation and backs up only the command files it will edit. It adds missing entries to `package.json` and `Makefile` without running the full upgrade or migrating `check`. The two operations share command detection and keep existing definitions.

Upgrade contract: a full harness upgrade overwrites **mustNotEdit CORE surfaces only** (`scripts/`, `.harness/selftest/`, the framework skeletons in `templates/` except the customisable `keep` templates, the manifest's classification, and the root operating-manual shims). It migrates the shipped self-tests from legacy `tests/` directories — by file name, so a copy from any older release moves, and only from a harness whose CORE still held `tests/`; the backup covers them — and leaves all other product tests there untouched. Missing instance files that a newer harness declares are created from their templates (never overwritten, never optional-component files). `progress-migrate` converts a single-file `PROGRESS.md` from before the generated dashboard. By default the upgrade lists missing commands. With `--apply-scripts` it also adds them and can migrate a shipped `check` chain to `check-full` (D-071, D-079). Every surface an adopter may own — including the root `LICENSE` copied at adoption, `.gitattributes`, `.nvmrc`, Makefile additions, package.json scripts, init.sh stack tweaks, manifest `productRoots`, project skills, docs, and all other INSTANCE state — is **never overwritten**. The adoption matrix's upgrade test enforces this: it corrupts a mustNotEdit surface, simulates an upgrade, and asserts the corruption was restored while every customization survived. In this repository the e2e layer (`npm run e2e`, when the branch touches adoption files or under CI or `--full`, D-080) runs the full adoption matrix (none/node/python/go/rust cells × harness check, product layers, feature cycle) plus the upgrade test and one run of the shipped self-tests from an adopter's layout; cells whose toolchain is missing report SKIP honestly.

Self-test placement (feat-029, D-040): the manifest key `frameworkRepository: true` marks this repository, and only this one — `create-harness` drops it from a new adopter's manifest and `harness-upgrade` never carries it (it is not among the framework-owned keys it refreshes). Where it is set, the `test` layer runs the runner's unit tests (`.harness/selftest/*.selftest.mjs`) and `e2e` runs the adoption matrix when the branch touches adoption (create-harness, harness-upgrade, the matrix, stack-detect, the manifest or `templates/`; always under CI or `--full`, feat-075, D-080), because the harness is the product here. The runner's tests are split by area into `framework-check*.selftest.mjs` files, which `node --test` runs in parallel, with their shared helpers in `framework-check-helpers.mjs`. In an adopter, `test` reports graph and WIP integrity separately from product tests. The stock script runs detected non-Node tests. For Node, append the product command to the graph check with `&&`. Until configured, product tests report SKIP. The standard runtime layer is required for a code feature (D-082). The `e2e` layer reports SKIP until the adopter wires its own end-to-end tests and `npm run check` stays short. `verify-chain` (`./init.sh`) ends with the environment smoke test in both, through the `selftest` mode; at session start this repository's `test`, `e2e` and `quality` layers report the full self-tests, the matrix and the coverage gate (which runs those self-tests again) as SKIP (`CW_INIT_SH=1`, feat-076, D-081). Each step of the chain prints one line plus its SKIP and WARN lines, and writes its full output to `.harness/logs/init/`. New adopters include `tests/` in `productRoots`; their conventional product tests are not harness CORE or self-test inputs. A non-boolean value fails manifest validation.

`harness-upgrade` first plans the upgrade: each framework-owned file (CORE surfaces, shipped skills, non-`keep` templates) is classified as add, update (content differs, line endings ignored) or unchanged, plus the manifest refresh and the instance files to create. `--dry-run` reports that plan and stops; a real run applies exactly that plan and reports the same lists (feat-032, D-043). Before an upgrade overwrites anything, `harness-upgrade` snapshots the current on-disk state of every file about to be touched via `scripts/harness-backup.mjs` (feat-012) — a safety net independent of git, for a dirty tree or a mustNotEdit file an adopter edited against policy. Backups are checksum-deduped (an upgrade that changes nothing skips a redundant backup), gzip-compressed per file, and live in `.harness/backups/` (gitignored — a local safety net, not durable evidence; the durable record of *what changed* is git itself). Retention keeps the 5 most recent unpinned backups; `backup-pin`/`backup-unpin` protect specific ones from pruning. `backup-restore <id|latest> [repo-dir]` reverts per file: a file that existed before the operation gets its content back, a file the operation newly created is removed.

## Enforcement

Architectural constraints are codified in `.harness/arch-rules.json` and enforced via:

```bash
make check-arch     # or: npm run check-arch
```

Each rule in `arch-rules.json` must include:
- `id` — unique rule identifier
- `description` — what the rule checks
- `check` — the verification command
- `expect` — a regex the command's output must match; the rule passes only when the command also exits 0, and a rule without a non-empty `check` and `expect` fails
- `what` — human-readable description of the violation
- `why` — why this rule exists
- `fix` — actionable fix instructions

A rule with `"kind": "forbid"` (feat-041, D-052) replaces `check` and `expect` with `pattern` (a regex tested per line), `paths` (globs) and optional `allow` (globs): `check-arch` searches the tracked files those globs select, inside the runner with no shell or dependency, and fails listing every match as `file:line: text` before the what/why/fix. Outside a git repository it reports SKIP, like the classification coverage of arch-005; any other failure to list the tracked files fails the rule. docs/USAGE.md has an example.

Bootstrap-time rules currently verify:

- required harness surfaces exist
- the feature tracker preserves WIP=1, dependency order, and (on a `lane/<feature-id>` branch) lane ownership
- framework docs do not drift back to template placeholders
- the manifest classifies every tracked file (reusability seam)
- feature declarations carry no leftover inline state — mutable fields live only in `.harness/state/<id>.json` shards
- the harness's own code avoids two patterns behind past Windows bugs (D-025): `os.EOL` in scripts (arch-007) and the `[\/]` separator class in regexes (arch-008); command strings never give `node -e` an unquoted script with parentheses, which cmd.exe accepts and sh rejects (arch-009, feat-056); and the CI adopters receive pins every action to a commit SHA (arch-010, #144)
- upgrade script discovery handles UTF-8 BOMs and suggested commands work outside the framework checkout (arch-011, arch-012)
- the gate reads zero-pass reports through npm aliases, resolves chained e2e tools and checks pytest summaries before awarding credit (arch-013 to arch-015)

Adopting projects should add language- and framework-specific checks as the codebase grows.

## Module Documentation

Co-locate architecture decisions with the code or harness surface they affect. Product modules should contain brief architecture notes once they exist; until then, keep framework-wide decisions in the root docs.

## References

- [DECISIONS.md](../DECISIONS.md) — Recorded architectural decisions
- [docs/decisions/](../docs/decisions/) — Detailed decision records
