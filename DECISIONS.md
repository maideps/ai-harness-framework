# Architectural Decisions Log

This file records significant architectural decisions, their context, alternatives considered, and consequences. It serves as durable cross-session memory for why the codebase is structured the way it is.

---

## Decision Template

```
### D-XXX: [Decision Title]

**Date:** YYYY-MM-DD
**Status:** proposed | accepted | deprecated | superseded by D-YYY
**Context:** [What problem are we solving? What constraints exist?]
**Decision:** [What did we decide to do?]
**Alternatives considered:**
- Alternative 1: [description] — Rejected because [reason]
- Alternative 2: [description] — Rejected because [reason]
**Consequences:**
- Positive: [benefits gained]
- Negative: [tradeoffs accepted]
```

---

## Recorded Decisions

### D-001: Verification layers report PASS / SKIP / FAIL

**Date:** 2026-08-17
**Status:** accepted
**Context:** Layer targets printed `[PASS]` even when no configuration existed (e.g. "No lint configuration found — skipping" followed by PASS), and `package.json` e2e/dev were `echo && exit 0`. This produced false confidence and violated the framework's own "skipping produces false confidence" principle.
**Decision:** Every verification layer reports exactly one of PASS (ran and succeeded), SKIP (not configured — does not count as verified), or FAIL (non-zero exit stops the chain). Unconfigured layers are represented by runner modes that print `[SKIP]` and exit 0.
**Alternatives considered:**
- Treating SKIP as PASS — rejected: indistinguishable from real verification.
- Failing on SKIP — rejected: harness-only bootstrap repos legitimately lack e2e.
**Consequences:**
- Positive: `make check` output is now an honest record of what actually ran.
- Negative: adopters must read the SKIP summary instead of assuming everything passed.

### D-002: e2e is part of make check

**Date:** 2026-08-17
**Status:** accepted
**Context:** `make check` ran lint → typecheck → test → build, but the Definition of Done requires Layer 3b (e2e) for cross-component changes, so `make check` could pass without e2e ever running.
**Decision:** `make check` runs all layers in order: lint → typecheck → test → build → e2e.
**Alternatives considered:**
- Keeping e2e separate — rejected: the gate must match the Definition of Done.
**Consequences:**
- Positive: the primary gate now matches the documented DoD.
- Negative: check is slightly slower on repos with real e2e suites.

### D-003: make vcr records a verification trail

**Date:** 2026-08-17
**Status:** accepted
**Context:** `make vcr` was documented as "Verify + check-arch + record" but recorded nothing.
**Decision:** After check and check-arch pass, `vcr` writes a JSON trail (kind, timestamp, git commit, active feature) to `.harness/trails/`.
**Alternatives considered:**
- Writing into feature evidence directly — rejected: trails are per-run records, not feature summaries.
**Consequences:**
- Positive: VCR runs leave durable, inspectable evidence.
- Negative: one small JSON file per vcr run.

### D-004: make-free verification path via npm scripts

**Date:** 2026-08-17
**Status:** accepted
**Context:** The framework requires make for its gates, but make is not present on all target environments (including the primary Windows machine this repo is developed on). Node is already a hard dependency via `scripts/framework-check.mjs`.
**Decision:** `package.json` exposes a `check` script (lint && typecheck && test && build && e2e) and feature layer commands reference the npm entrypoints; Makefile targets remain for environments with make.
**Alternatives considered:**
- Requiring make everywhere — rejected: needless environment coupling.
- Removing the Makefile — rejected: make targets are a documented, useful surface.
**Consequences:**
- Positive: verification works on any machine with Node; both surfaces stay in sync because they delegate to the same runner.
- Negative: two entry surfaces to keep aligned (mitigated by `ensureMakeTargets` and the npm mirror).

### D-005: Reusability is guaranteed by a classified seam contract

**Date:** 2026-08-18
**Status:** accepted
**Context:** "Reusable" is an aspiration until the framework states which files adopters may customize and which are invariant. Adopter skeletons (PROGRESS.md, feature_list.json) were conflated with this repo's own instance state.
**Decision:** `.harness/manifest.json` classifies every surface as CORE (ships as-is, must not edit), TEMPLATE (skeletons in `templates/`), or INSTANCE (project-owned state that never ships). The manifest is validated by a `manifest` runner mode and enforced by arch-004. Layout changes must update the manifest and docs/ARCHITECTURE.md in the same commit.
**Alternatives considered:**
- Prose-only seam documentation — rejected: drift is invisible without a machine check.
- A separate package repository for the core — rejected for now: one repo serving as both product and dogfood instance is simpler at this stage.
**Consequences:**
- Positive: upgrade survival, adoption, and distribution can all be tested against one machine-readable contract.
- Negative: every layout change now has one extra file to keep accurate (accepted cost).

### D-006: One Node runner, two surfaces, bash shims

**Date:** 2026-08-18
**Status:** accepted
**Context:** Harness operations were split across five bash scripts (`check-arch.sh`, `verify-feature.sh`, `session-trace.sh`, `clean-state-check.sh`) plus inline Makefile recipes and init.sh logic, with jq/node fallback branches duplicated everywhere. Bash-only tooling breaks the Windows-first environment and every copy of logic is a drift risk.
**Decision:** The Node runner (`scripts/framework-check.mjs`) is the single canonical implementation of every harness operation. A new `scripts/stack-detect.mjs` module is the single source of truth for project-stack detection (runtime, package manager, per-layer commands, install step, verification chain) and is consumed by init.sh and the verification layers. Makefile targets and npm scripts are thin 1:1 mirrors that delegate to the runner; the four bash scripts become `exec node …` shims. The harness runtime is Node ≥ 18 for all adopters regardless of their product stack.
**Alternatives considered:**
- Keeping bash as the canonical implementation with a Node fallback — rejected: two implementations of every check, and bash is not portable to the Windows-first environment.
- Deleting the bash entrypoints entirely — rejected: documented surfaces (`bash scripts/verify-feature.sh feat-001`) and existing tooling reference them; thin shims preserve compatibility at zero logic cost.
- A shell module shared by init.sh and the Makefile — rejected: make and bash cannot import a common shell module cleanly, and detection logic belongs next to the runner that executes it.
**Consequences:**
- Positive: one implementation per operation; `make check` ≡ `npm run check` by construction; stack detection works for node/python/go/rust/jvm/dotnet hosts from one module; session traces, feature verification, and clean-state checks are portable to Windows.
- Negative: make targets now require Node (already a hard dependency of the harness); `run-layer` executes package.json script values directly, so pre/post npm hooks do not run (documented in ARCHITECTURE.md).

### D-007: The seam manifest classifies every tracked file

**Date:** 2026-08-18
**Status:** accepted
**Context:** The manifest classified CORE and INSTANCE but was silent about README.md, docs/, LICENSE, .gitignore, .nvmrc, .claude/settings.json, and package-lock.json. README.md carried this repo's feature roadmap (project-specific content) in a surface distribution would touch, and adopters had no skeletons for the project docs every repository needs. Distribution could not answer "does this file ship?" for half the repo.
**Decision:** The manifest now classifies every tracked file: `core` (ships as-is, now including LICENSE and .nvmrc), `templates` (skeletons, now including project README, .gitignore, and docs/PRODUCT, ARCHITECTURE, OBSERVABILITY, TOOLS, decisions/index), and `instance` (this repo's state, now including README.md, docs/, .gitignore, .claude/settings.json, package-lock.json, trails, trace placeholder). A new arch-005 rule fails on any tracked file that is not classified or is claimed twice. Adopters exempt their product code with a `productRoots` key (the only manifest field they may edit). Precedence: a specific INSTANCE or TEMPLATE claim overrides a directory-level CORE claim; INSTANCE+TEMPLATE ambiguity is an error. Instance-specific content (this repo's roadmap, feat-001 history) was removed from reusable docs.
**Alternatives considered:**
- Shipping README/docs as CORE — rejected: project docs are project-specific by nature; shipping this repo's filled versions leaks one project's roadmap into every adopter.
- Coverage check over the whole repo without exemptions — rejected: adopters' product code would fail the harness's own arch check; `productRoots` makes the exemption explicit and machine-readable.
**Consequences:**
- Positive: distribution (feat-006) has one machine-readable answer for every file; adopters receive project-shaped doc skeletons instead of nothing or leaked instance content; arch-005 prevents silent drift.
- Negative: every new tracked file in this repo must be classified (accepted cost, enforced by arch-005); adopters with product code must list their roots in `productRoots`.

### D-008: Skills are capability packs validated by the runner

**Date:** 2026-08-18
**Status:** accepted
**Context:** How-to knowledge (how to run a feature cycle, verify honestly, hand off a session) lived only inside AGENTS.md prose — no load-when-relevant granularity, no adopter extension point, no machine check. The lidr-specboot reference harness demonstrated a proven format: per-skill folders with SKILL.md frontmatter (name, description), a When to Use section, workflow phases, and quick-reference checklists.
**Decision:** The harness ships a `skills/` CORE directory with six framework-native skills (feature-cycle, verification, session-handoff, adopt, release, write-skill) in the lidr-style format. The runner's lint layer validates every skill: SKILL.md present, frontmatter name matches its folder, description present, "## When to Use" section present. Adopters may add project skills under `skills/` (mayEdit) but must not modify shipped skills.
**Alternatives considered:**
- Keeping skill knowledge only in AGENTS.md — rejected: no granular load conditions, no extension point, nothing to validate.
- Adopting lidr-specboot's full agents/skills/symlink structure — rejected: role agents and multi-copilot symlinks are out of scope for this harness's verification loop; the skill format is the transferable part.
**Consequences:**
- Positive: capability packs are discoverable, loadable, and machine-validated; adopters get a documented extension point; AGENTS.md stays process law while skills carry how-to.
- Negative: skills are a new surface to keep accurate; skill authors must follow the format (enforced by lint).

### D-009: Multi-copilot shims and project standards complete the portability surface

**Date:** 2026-08-18
**Status:** accepted
**Context:** The harness's canonical contract lived in AGENTS.md with a CLAUDE.md shim only; Copilot and Gemini conventions had no entry point, and adopters had no place for project coding standards (the lidr-specboot reference harness carries base-standards.md plus backend/frontend/docs standards). Commit discipline, pre-gate review, and docs-drift rules were scattered across prose instead of being loadable skills.
**Decision:** Add `codex.md` and `GEMINI.md` thin shims pointing at AGENTS.md (CORE, no symlinks — portable on Windows), a `docs/STANDARDS.md` adopter skeleton (`{from: templates/docs/STANDARDS.md, to: docs/STANDARDS.md}`) plus this repo's filled instance copy, and three new skills: `commit` (focused commits), `review` (independent pre-gate pass), `update-docs` (same-commit docs-drift rule). The shims join the required surfaces (lint, clean-state-check).
**Alternatives considered:**
- Symlinking per-copilot files like lidr-specboot — rejected: symlinks fail without privileges on Windows; plain shim files are simpler and portable.
- A single multi-copilot file — rejected: each tool looks for its own conventional filename.
**Consequences:**
- Positive: the harness exposes itself to Copilot, Gemini, and Claude conventions with zero duplication of the contract; coding standards have a home; commit/review/docs discipline is loadable and validated.
- Negative: two more root files to keep as thin shims (enforced as required surfaces).

### D-010: The e2e layer is the adoption matrix; product stacks win; upgrades never overwrite adopter-owned surfaces

**Date:** 2026-08-19
**Status:** accepted
**Context:** The e2e layer reported SKIP — the framework had never proven it could be adopted. The matrix's first run exposed a real seam flaw: an adopter repo always contains the harness's own package.json (CORE), so stack detection resolved every adopter to node and shadowed python/go/rust products. It also forced a decision on upgrade semantics: how does a harness upgrade avoid clobbering customizations while still delivering fixes?
**Decision:** (1) `npm run e2e` runs a real adoption matrix (`scripts/adoption-matrix.mjs`): throwaway repos are generated from the manifest for none/node/python/go/rust cells, and each runs check-arch, the product layer chain, and a full feature cycle through verify-feature; cells whose toolchain is absent SKIP with a reason. (2) Detection order is product-first: python/go/rust/jvm/dotnet markers are checked before package.json, which becomes the node fallback. (3) Upgrade contract: overwrite mustNotEdit CORE only; never overwrite mayEdit/mustEdit surfaces (Makefile, package.json, init.sh, manifest productRoots, skills additions, docs, INSTANCE state). A customization-survival upgrade test enforces it. (4) Layer 2 now also runs `node --test tests/` for the runner's own logic; verify-feature records which layers reported SKIP in the evidence string; session-trace merges atomically (tmp + rename).
**Alternatives considered:**
- Keeping e2e as a SKIP reporter — rejected: adoption was unverified; the matrix found real bugs the SKIP reporter would have hidden.
- Harness-scripts-first detection with per-stack overrides — rejected: fragile; product-first is a simple, predictable rule.
- Full-overwrite upgrades — rejected: destroys adopters' customization work; never-overwrite plus mustNotEdit refresh is the survival guarantee.
**Consequences:**
- Positive: adoption is proven on every `npm run check`; stack detection matches what adopters actually have; upgrades are safe by construction; the runner has unit tests.
- Negative: e2e is slower (five throwaway repos per run); missing toolchains report SKIP rather than being exercised — real-toolchain coverage still depends on the environment running the matrix.

### D-011: The multi-repo component is an opt-in skeleton set aggregated by verify-all

**Date:** 2026-08-19
**Status:** accepted
**Context:** The roadmap's multi-repo extension (contracts/, tasks/, repositories/*/scripts/verify, scripts/verify-all) had no activation story: where do the files come from, and how do single-repo adopters stay unaffected?
**Decision:** The component ships as `templates/multi-repo/*` skeletons whose declared destinations land on optional-component markers (accepted by the template destination validation alongside INSTANCE). Activation is copying them into place. A root `scripts/verify-all` launcher dynamically imports its `.mjs` implementation so it works whether the adopter uses CommonJS or `"type": "module"`. It runs every `repositories/*/scripts/verify`, `verify.mjs`, or `verify.cjs` and aggregates PASS/SKIP/FAIL; `npm run verify-all` / `make verify-all` delegate to a runner mode that SKIPs gracefully when the component is absent. The optional verify-all gate is part of `check` and skips when the markers are absent. Classification precedence now includes optional markers (a specific optional claim beats the scripts/ directory-level CORE claim). The adoption matrix covers ESM/CommonJS entrypoints and failures; an unclassified stray file still fails arch-005.
**Alternatives considered:**
- Bash verify-all — rejected: the harness runtime is Node; bash is not portable to the Windows-first environment.
- Keeping verify-all outside `make check` — superseded: its runner reports SKIP when optional markers are absent, so single-repo checks remain unaffected while multi-repo projects get the root gate automatically.
**Consequences:**
- Positive: multi-repo projects get a one-command gate with honest per-repo tri-state; single-repo behavior is unchanged and covered by the matrix; the component is a first-class, manifest-declared opt-in.
- Negative: one more surface (verify-all) to mirror across make/npm; the example repository skeleton SKIPs until the adopter adds real checks (documented behavior).

### D-012: Distribution tools read the manifest; the matrix dogfoods them

**Date:** 2026-08-19
**Status:** accepted
**Context:** Adoption was only possible by hand-copying files or through the matrix's internal copy logic. feat-006 promised create/upgrade/audit tooling driven by the manifest.
**Decision:** Three Node tools ship in `scripts/` (also `bin` entries and make/npm mirrors): `create-harness` generates an adopter repo from the manifest (CORE as-is, templates per `{from, to}`, runtime surfaces, never overwrites existing files); `harness-upgrade` applies the D-010 contract (overwrites mustNotEdit CORE only); `harness-audit` reports manifest validity, classification coverage, template placement, and skills structure locally. The adoption matrix was refactored to consume `create-harness` and `harness-upgrade` instead of its own copy logic — the e2e layer now proves the distribution tools directly.
**Alternatives considered:**
- Keeping the matrix's internal copy logic and adding separate tools — rejected: two implementations of adoption would drift exactly like the bash/Node split feat-003 eliminated.
- A single do-everything CLI — rejected: create, upgrade, and audit have different contracts (generate / preserve / report).
**Consequences:**
- Positive: adoption is a one-command operation; upgrades are safe by construction and machine-checked; audits give adopters a local health report; npx distribution works after publish via the `bin` entries.
- Negative: three more tools to keep in sync with the manifest (mitigated: the matrix exercises them on every `npm run check`).

### D-013: Reports and sweeps organize runtime traces without touching instance state

**Date:** 2026-08-19
**Status:** accepted
**Context:** Session traces accumulate forever and had no aggregate view; the roadmap's sweep/report promised drift detection and archival. Session traces were already merged start/end records (feat-003), so the remaining work was aggregation and lifecycle.
**Decision:** `npm run report` (`scripts/harness-report.mjs`) aggregates `.harness/traces/` into a per-session digest with totals over a window (default 7 days, `--days`/`--json` flags). `npm run sweep` (`scripts/harness-sweep.mjs`) archives traces older than a threshold (default 30 days) to `.harness/traces/archive/`, prunes orphaned `.tmp` files and stale open records, and reports structural drift by running the runner's manifest mode (report-only). The sweep never mutates instance state — it only organizes gitignored runtime artifacts. Aggregation logic has unit tests (tests/report.test.mjs).
**Alternatives considered:**
- Deleting old traces instead of archiving — rejected: history is cheap and archived records stay inspectable.
- Making the sweep fail on drift — rejected: sweep is a maintenance operation, not a gate; it reports and leaves the gate to check-arch.
**Consequences:**
- Positive: sessions gain a digest view; trace directories stay bounded; drift is visible on every sweep.
- Negative: archived traces are gitignored runtime artifacts — teams wanting durable history should rely on `.harness/trails/` evidence files, which remain tracked.

### D-014: `feature_list.json` keeps its own schema instead of the bibliography's

**Date:** 2026-08-26
**Status:** accepted
**Context:** `repo-completion-plan.md` (an early planning doc, written against the vendored `base/learn-harness-engineering` reference clone) directed normalizing `feature_list.json` to that source's shape (`id`/`priority`/`area`/`title`/`user_visible_behavior`/`status`/`verification`/`evidence`/`notes`, with status values `not_started`/`in_progress`/`blocked`/`passing`). The schema this harness actually shipped is narrower: `id`/`name`/`behavior`/`state`/`verification`/`evidence`/`dependencies`/`layers`, with state values `planned`/`active`/`passing`. This divergence was never recorded, so a reader comparing the two would see an unexplained gap.
**Decision:** Keep the shipped schema. `priority` and `area` add sorting/grouping metadata this harness doesn't use — features gate strictly through `dependencies` and the WIP=1 rule, not priority ranking or area grouping. `title`/`user_visible_behavior` are renamed to `name`/`behavior` for brevity; they carry the same meaning. `not_started` was folded into `planned` (no separate `blocked` state — a blocked feature simply stays `planned` until its dependency is `passing`, which `dependencies` already encodes). `layers` and `dependencies` are additions the bibliography schema didn't have, needed for WIP=1 enforcement (arch-002) and the per-layer verify-feature gate (D-001).
**Alternatives considered:**
- Migrating to the bibliography schema — rejected: `priority`/`area`/`notes` would be unused fields carried for parity alone, and `blocked` as a distinct state duplicates what `dependencies` already expresses.
**Consequences:**
- Positive: the schema stays minimal and every field is load-bearing for an actual runner behavior (arch-002, verify-feature, WIP=1).
- Negative: a reader coming from the bibliography's `repo-completion-plan.md` sees a schema that doesn't match section 2 of that plan; this entry is the pointer that resolves the apparent gap.

### D-015: `.harness/` ships narrower than the bibliography's five-directory model

**Date:** 2026-08-26
**Status:** accepted
**Context:** `base/sources/agentic-repository-harness-guide.md` (the vendored bibliography) models `.harness/` as `instructions/`, `workflows/`, `skills/`, `policies/`, `evals/`, `templates/`. This harness ships `.harness/manifest.json`, `.harness/arch-rules.json`, `.harness/traces/`, and `.harness/trails/` instead — a different, narrower set, with `skills/` and `templates/` promoted to repo-root directories rather than nested under `.harness/`.
**Decision:** Keep the shipped layout. `instructions/` and `policies/` duplicate what AGENTS.md already states as process law (D-005, D-009); splitting that prose into two more directories was considered and rejected in the D-009 write-up already. `workflows/` and `evals/` have no runner consumer in this harness — nothing reads or enforces them — so shipping empty directories would be unclassified surface with no behavior behind it. `skills/` and `templates/` exist, but at repo root (not nested under `.harness/`) because `create-harness` needs to read `templates/` to generate adopter skeletons and both are large enough to warrant top-level visibility rather than being buried three levels deep. `.harness/` itself is reserved for the machine-checked contract surfaces (manifest, arch-rules) and gitignored runtime output (traces, trails) — not prose.
**Alternatives considered:**
- Adopting the full five-directory model — rejected: `instructions/`/`policies/` would fork the single source of truth D-009 already established in AGENTS.md; `workflows/`/`evals/` would ship with no runner behavior, violating the "no unclassified surface" principle behind arch-005 (D-007).
**Consequences:**
- Positive: `.harness/` stays small and every file in it is either a validated contract (manifest, arch-rules) or gitignored runtime evidence (traces, trails) — no prose duplication, no dead directories.
- Negative: a reader coming from the bibliography's `.harness/` tree expects `instructions/`/`workflows/`/`policies/`/`evals/` and won't find them; this entry is the pointer that explains why.

### D-016: Multi-agent means agent-agnostic, not concurrent coordination

**Date:** 2026-08-26
**Status:** superseded by D-017
**Context:** The framework's multi-agent property had never been stated explicitly in DECISIONS.md, only demonstrated through the shims (D-009: `codex.md`, `GEMINI.md`, `CLAUDE.md` all pointing at the single AGENTS.md contract). Left unstated, a reader could reasonably assume "multi-agent" means concurrent/coordinating agents working the same session, which is not what this harness does or is scoped to do.
**Decision:** State explicitly: this harness is agent-agnostic — any single agent (Claude, Codex, Gemini, or another tool that reads AGENTS.md) can drive a session through the shared contract, one agent per session. Concurrent multi-agent coordination (multiple agents working the same feature simultaneously, hand-off protocols mid-session, shared-state locking beyond WIP=1) is out of scope for v1.
**Alternatives considered:**
- Leaving the boundary implicit — rejected: implicit scope invites both adopters and future contributors to build toward concurrent coordination as if it were a gap rather than a deliberate boundary.
**Consequences:**
- Positive: the scope boundary is now a recorded decision, not just an emergent property of the shim design; future proposals to add concurrent coordination are a new decision against this one, not a bug fix.
- Negative: none — this records existing, working behavior; it changes nothing about the runner or the shims.

### D-017: Concurrent coordination is in scope, via worktree isolation, not a lock/lease layer

**Date:** 2026-09-09
**Status:** accepted
**Context:** D-016 fixed the boundary at "one agent per session, no concurrent coordination" and required any reversal to be recorded as a decision, not a silent bug fix. The user asked how to run multiple agents against this framework in parallel. Analysis of the runner surfaced five concrete collision points if two sessions ran against one checkout at once: (1) WIP=1 is enforced globally across the whole feature_list.json (`ensureFeatureGraph`, arch-002); (2) `verify-feature`'s evidence write is a whole-file read-modify-write on feature_list.json — a lost-update race under two concurrent writers; (3) `clean-state-check` requires a fully clean `git status`, so one session's in-progress work fails another session's gate; (4) `session-trace end` pairs against "the latest session-start file" and merges via read + `renameSync`, which mispairs and races under concurrent sessions; (5) PROGRESS.md/DECISIONS.md/session-handoff.md are single-writer markdown files that collide on simultaneous session-end. A lock-file/lease design (claim files with atomic `wx` create, stale-claim expiry) was drafted to solve all five, but `git worktree` already solves (3) and (4) for free — `git status` and the gitignored `.harness/traces/` are naturally worktree-scoped — and git's own branch-checkout exclusivity (a branch can only be checked out in one worktree at a time) already gives mutual-exclusion on "who owns this feature" with no lock file and no stale-claim reaper needed. That leaves (1) and (2), which a worktree alone converts from a silent runtime race into a merge conflict on feature_list.json — better, but still a tax on every lane landing.
**Decision:** Reverse D-016's scope boundary. Concurrent multi-agent work is supported through two composed mechanisms, planned as feat-010 and feat-011: **(a) Worktree Lanes** — each concurrent agent works in its own sibling git worktree on a `lane/<feature-id>` branch; arch-002's WIP=1 check is re-scoped from "at most one active feature in the whole file" to "at most one active feature per lane," detected via the current git branch. **(b) Sharded Feature State** — the mutable fields (state, evidence, owner, timestamps) move out of the single feature_list.json into one file per feature under `.harness/state/<id>.json`; feature_list.json keeps only declaration fields (id, name, behavior, dependencies, layers) and changes rarely. Two lanes landing different features then touch disjoint tracked paths and merge without conflict by construction — no lock file, no lease, no reaper process. A new invariant (enforced in CI, not by a lock): a lane's diff may only touch its own feature's shard file.
**Alternatives considered:**
- A lock-file/lease layer (`.harness/agents/<id>/claim.json`, atomic create-or-fail, stale-claim expiry) — rejected as the primary mechanism: git worktrees already provide the exclusivity guarantee (branch checkout) that a lock file would reimplement, for free and without a reaper to maintain.
- Relaxing arch-002 to a global "WIP=N" instead of re-scoping it per lane — rejected: this deletes the invariant rather than generalizing it; a global N loses the property that makes a single session's state resumable and auditable.
- Leaving feature_list.json as one file and accepting merge conflicts on every lane landing — rejected: cheap short-term, but the whole point of adding lanes is to remove coordination tax, and a conflict-on-every-landing design keeps most of it.
- A full control-plane/task-queue redesign (promoting `templates/multi-repo/tasks/` into a dispatchable queue, DAG scheduling over `dependencies`) — deferred, not rejected: worktrees plus sharded state is the minimal change that unlocks real parallel lanes; the queue/DAG layer is a larger, separate feature to consider only after lanes are proven.
**Consequences:**
- Positive: multiple agents can work genuinely independent features in parallel with git itself as the coordination primitive; the five collision points above are resolved by construction (worktree scoping) or by disjoint file paths (sharding), not by a new stateful subsystem to keep correct; review bandwidth remains the honest ceiling on how many lanes are worth running, unchanged by this decision.
- Negative: `arch-002` gains lane-awareness (git-branch detection) it did not need before; `.harness/state/` is a new surface requiring manifest classification and an arch-005 update; adopters following this harness now need to understand two coordination primitives (branch = exclusivity, shard path = conflict-freedom) instead of one flat file; feat-010/011 are declared `planned` only — this decision authorizes the design, not yet the implementation.

### D-018: Sharded feature state is a hard cutover, not a dual-read compatibility layer

**Date:** 2026-09-09
**Status:** accepted
**Context:** Implementing feat-011 required choosing how feature_list.json's inline state/status/evidence fields would migrate to .harness/state/<id>.json shards. Two options existed: (a) dual-read — keep accepting inline fields forever as a fallback when no shard exists, so old data and old test fixtures never need to change; (b) hard cutover — the shape check (ensureFeatureShape, Layer 1b) rejects any inline state/status/evidence outright, and a migrate-feature-state command does the one-time move. Dual-read is less upfront work but leaves two permanent code paths for the same data and never actually completes the promise feat-011 makes ("feature_list.json keeps only declaration fields") — the inline fields would simply never go away for anyone who doesn't opt into cleaning them up.
**Decision:** Hard cutover. ensureFeatureShape fails on any inline mutable field in feature_list.json, pointing at migrate-feature-state in the failure message. migrate-feature-state (its own command, full Makefile/npm/docs surface, not just a hidden CLI mode) moves inline data into shards and strips it from the declaration file; it is idempotent and never overwrites a shard that already exists (so a partially-migrated repo with fresher shard data than stale inline leftovers is not clobbered). This repo's own feature_list.json (feat-001 through feat-011) was migrated with the same command before this decision's commit, so the harness dogfoods the new schema immediately rather than carrying legacy data.
**Alternatives considered:**
- Dual-read fallback (shard wins if present, else read inline) kept indefinitely — rejected: matches D-006's prior rejection of "two implementations of every check" for the bash/Node split; here it would be two implementations of "where does feature state live" that never converge.
- Auto-migrating on every check-arch/typecheck run instead of a separate command — rejected: a verification gate that silently rewrites files on every run is a surprising side effect (verification should verify, not mutate); a named, explicit command matches the existing harness-upgrade/harness-audit pattern of separate, deliberate operations.
**Consequences:**
- Positive: exactly one code path reads feature state (loadFeaturesWithState()); the declaration-only promise is actually true for this repo today, not aspirational; arch-006 gives drift a machine-checked, visible failure instead of silent dual-schema tolerance.
- Negative: this is a breaking change for any adopter already running the older inline-state schema — schemaVersions.featureList bumped 1→2 (manifest/package.json version 0.4.0→0.5.0, matching the D-007/D-010 precedent of bumping on schema changes) and they must run migrate-feature-state once after upgrading; no automatic migration runs during harness-upgrade itself (INSTANCE state is never touched by upgrades, per D-010).

### D-019: Upgrade backups are local, gitignored, and scoped only to what an upgrade overwrites

**Date:** 2026-09-09
**Status:** accepted
**Context:** User asked for an analysis of `Gentleman-Programming/gentle-ai` (a multi-agent ecosystem configurator, not a project-level harness — most of its surface doesn't transfer) for portable ideas. Its rollback system was the strongest match: every install/sync/upgrade snapshots config files, checksum-deduped, gzip-compressed, retained 5-most-recent-unpinned with pin protection, restore correctly reverting files an operation newly created. This exposed a real gap in `harness-upgrade` (D-010): it overwrites mustNotEdit CORE surfaces with no safety net beyond git — meaning an upgrade run against a dirty, uncommitted tree, or against a mustNotEdit file an adopter edited against policy, loses that content with no recovery path except git history, which may not exist yet.
**Decision:** Port the pattern, scoped narrowly to what `harness-upgrade` actually overwrites (`MUST_NOT_EDIT_SURFACES`: AGENTS.md, CLAUDE.md, codex.md, GEMINI.md, LICENSE, .nvmrc, scripts/) — not a general-purpose backup system. `createBackup` snapshots the current on-disk state of every file about to be touched (per-file, not a single tarball — no tar dependency needed, `node:zlib` gzips each file individually), records `existed: true/false` per file so restore correctly removes files the operation newly created rather than restoring stale content for them, dedups against the most recent backup by checksum, and keeps the 5 most recent unpinned backups (pinned ones survive regardless of age). Backups live in `.harness/backups/`, which is **gitignored** — a deliberate choice: this is a local safety net for the moment between "upgrade ran" and "you noticed something's wrong," not a durable record. The durable record of what changed stays git itself, per this harness's own "repository is the system of record" principle (already the basis for how `.harness/trails/` vs `.harness/traces/` are treated).
**Alternatives considered:**
- Tracking backups in git (committing snapshots) — rejected: every upgrade would commit a new gzipped blob into history forever, bloating the repo for a safety net that's only useful in the narrow window before the next commit; git already durably records every *committed* state, a backup only needs to cover the *uncommitted* gap.
- A general-purpose backup system covering any file, not just upgrade-overwritten surfaces — rejected: scope creep past what the actual gap was; `harness-upgrade` is the only operation in this harness that destructively overwrites files an adopter might have touched, so that's the only operation that needs a snapshot.
- Porting gentle-ai's Engram (persistent, MCP-driven, cross-machine-syncable memory) as part of this same effort — rejected as a separate, much larger decision: it would duplicate what PROGRESS.md/DECISIONS.md/`.harness/trails/` already do deliberately as flat, git-tracked files, and cross-machine sync of a side database contradicts "the repository is the system of record" rather than extending it. Noted as considered-and-rejected, not silently skipped.
**Consequences:**
- Positive: `harness-upgrade` now has a real rollback path independent of git, tested both in isolated unit tests (`tests/harness-backup.test.mjs`) and end-to-end via the adoption matrix's upgrade test (a real `upgrade()` call creates a backup, restoring it reproduces the pre-upgrade corruption, proving fidelity rather than just structure); dedup means running upgrade repeatedly with no changes doesn't accumulate redundant backups.
- Negative: another local directory (`.harness/backups/`) an adopter needs to know exists, though it requires zero action from them (created automatically, pruned automatically); a pinned backup must be pinned *before* seven more backups age it out, not after — pruning runs on every `createBackup` call, so retroactive rescue isn't possible (documented in USAGE.md and caught by an early, wrong version of the prune test during this session).

### D-020: The progress-log check validates a set, not a sequence; adopter session-scratch files are gitignored, not classified

**Date:** 2026-09-15
**Status:** accepted
**Context:** Two files from real-world use of this harness — `DOGFOODING-FEEDBACK-payroll.md` (from-the-outside feedback, gathered by running a real 15-feature project through the framework) and its companion `IMPROVEMENT-HANDOFF.md` (from-the-inside review) — surfaced two decisions during feat-013 (Round 1 of the dogfooding feedback):
1. The dogfooding doc's own suggested fix for its Tier 1 item 3 ("nothing lints the session log") was: parse `### Session N` headers and fail if `N` isn't strictly increasing by 1. Implementing that literally against this repo's own `PROGRESS.md` would have immediately failed: Session 020 was written and logged *before* Session 019 (a same-day hotfix session got written up out of order), which is legitimate history, not a bug — only the later-reported duplicate ("Session 016" appearing twice, different dates) is an actual defect.
2. `DOGFOODING-FEEDBACK-payroll.md` needs *some* disposition — the new untracked-file warning (this same feature) immediately flagged it as unclassified. The manifest's seam contract exists to answer "does this file ship, and to whom" for every tracked file; this file answers neither question meaningfully — it's a point-in-time report to the maintainer, not a project artifact.
**Decision:** (1) `ensureProgressLog()` validates the *set* of session numbers (no duplicates, no gaps once sorted) rather than the order they appear in the file. A legitimate out-of-order write stays valid; only a genuine duplicate or a missing number fails. (2) `DOGFOODING-FEEDBACK-payroll.md` is gitignored, joining `IMPROVEMENT-HANDOFF.md` under the same rule and the same stated reason ("local-only session handoff scratch notes (not project documentation)") — not given a `productRoots` entry, because it was never going to ship or apply to an adopter either way.
**Alternatives considered:**
- Implementing the literal file-order check as specified — rejected: it would have failed this repo's own real, correct history on the first run, which is a strong signal the literal spec was wrong, not that the history needed fixing.
- Classifying the dogfooding/handoff docs as `productRoots` (product-owned, tracked) instead of gitignoring — rejected: `productRoots` exists for a repo's actual product code and repo-only infra (e.g. `repo-completion-plan.md`, `.github/workflows/publish.yml`) that legitimately lives in the repo forever; these two files are dated, addressed-to-the-maintainer snapshots that stop being relevant once acted on, closer to a chat transcript than to documentation.
**Consequences:**
- Positive: the progress-log check is actually usable against this repo's own history (validated immediately — no false positive on 24 real sessions); the untracked-file warning from this same feature doesn't nag about a file class that was never going to be committed.
- Negative: a future session-feedback file with a different name will need the same one-line `.gitignore` addition rather than matching a wildcard pattern — accepted, since a wildcard broad enough to catch arbitrary future filenames would risk silently ignoring something that should have been tracked.

### D-021: Backup ids are forced strictly monotonic, not left to clock resolution

**Date:** 2026-10-12
**Status:** accepted
**Context:** While adopting the harness in a new project, `npm run check` failed intermittently on two tests in `tests/harness-backup.test.mjs` (reproduced in 5 of 5 runs here). `createBackup` derived the backup id from `new Date().toISOString()`, which has millisecond resolution. Two backups created in the same millisecond got the same directory name, so the second silently overwrote the first, and `listBackups` (sorted by `createdAt`) could not order them. A clock stepping backwards would have the same effect.
**Decision:** `createBackup` now computes the creation time as `max(now, latestExistingBackup + 1ms)` and derives both `createdAt` and the id from that single value, so ids are unique and strictly ordered. A regression test creates 20 backups back-to-back and asserts distinct ids and that `list` and `latest` resolve to the newest.
**Alternatives considered:**
- Random or counter suffix on the id — Rejected: ids would no longer sort chronologically by name, and `createdAt` ties would still be ambiguous.
- Relaxing the failing tests (sleeping between backups) — Rejected: it hides a real defect that a fast `harness-upgrade` followed by another operation could hit.
**Consequences:**
- Positive: backup ids are collision-free and ordering is deterministic; the backup tests are no longer flaky (15 of 15 passing runs after the change).
- Negative: under a burst of backups a `createdAt` can run a few milliseconds ahead of the wall clock — harmless for a local safety net.

### D-022: Adoption-matrix fixtures use canonical layer scripts, not the host repo's customised ones

**Date:** 2026-10-12
**Status:** accepted
**Context:** `npm run e2e` runs the adoption matrix in every repo that carries the harness. The matrix generates throwaway adopters with `adopt()`, which copies CORE from `HARNESS_ROOT` — in an adopter repo that is the adopter's own tree, including its customised `package.json`. Customising the layer scripts is a documented, supported point (`lint`, `typecheck`, `test`, `build` pointed at product tooling), yet the moment an adopter did it, every fixture inherited scripts referencing files the fixture does not contain, and the matrix failed in 6 places (all cells plus the upgrade test) although the harness and the product were healthy. Found while adopting the harness in a FastAPI + React project, which appends Python tooling to the layer scripts.
**Decision:** `buildAdopter()` now calls `normalizeFixtureScripts()` straight after `adopt()`: the six layer scripts and `check` are reset to the canonical harness values (`node scripts/framework-check.mjs <layer>`, and the `npm run` chain). Other adopter scripts are left untouched. The helper is exported and unit-tested. Verified end to end: a copy of the framework with poisoned `lint`/`test` scripts failed 6 matrix checks with the old code and passed all of them with the new code.
**Alternatives considered:**
- Skip the matrix (report SKIP) in any repo that is not the framework source — Rejected: needs a reliable "am I the framework?" marker that does not exist, and the matrix is still a useful harness-integrity check for adopters.
- Ship a pristine `package.json` template and build fixtures from it — Rejected: a second copy of the scripts to keep in sync with the real one; normalising the handful of layer entries is smaller and cannot drift.
- Tell adopters to replace the `e2e` script with their own — Kept as guidance (docs/USAGE.md) for when they have product e2e tests, but not a fix: the failure appeared with `e2e` left at its default.
**Consequences:**
- Positive: customising layer scripts is safe, as documented; the matrix tests the harness regardless of how the host repo is wired.
- Negative: if the canonical layer-script values ever change, `normalizeFixtureScripts` must change with them (the unit test asserts the current values, so a drift fails loudly).

### D-023: Adopter CI verifies the project and uses an instance Node pin

**Date:** 2026-10-14
**Status:** accepted
**Context:** The CI template installed the framework's Python, Go, and Rust toolchains and ran its adoption matrix, while its CORE `.nvmrc` forced every adopter to use the framework's Node version. This made copied CI test the wrong project configuration and prevented adopters from changing the Node pin without editing CORE.
**Decision:** The adopter CI template now uses the generated `.nvmrc`, optional setup script, and the project's `check` and `check-arch` commands. It sets `CW_SKIP_ADOPTION_MATRIX` so the default framework e2e entrypoint skips the adoption matrix in adopters; the matrix remains in this repository's own workflow. `.nvmrc` is seeded from a template and classified as INSTANCE, so adopters can change it and upgrades preserve that choice.
**Alternatives considered:**
- Keep `.nvmrc` as CORE and ask adopters to change `engines.node` — Rejected: the runtime pin would still be overwritten by harness upgrades and would not support projects that configure Node only through `.nvmrc`.
**Consequences:**
- Positive: generated adopters use a modern Node version by default and can select their own version without changing CORE.
- Negative: adopters that use a different version manager should update `.nvmrc` to match their supported runtime.

### D-024: Adopter LICENSE is copied once and preserved by upgrades

**Date:** 2026-10-14
**Status:** accepted
**Context:** `harness-upgrade` treated the root `LICENSE` as an immutable CORE surface and overwrote adopter-specific copyright lines on every upgrade, despite adoption projects needing to name their own copyright holder.
**Decision:** Ship the MIT starter as `templates/LICENSE` and declare it as a template destination to root `LICENSE`. Classify the root file as INSTANCE and exclude it from the surfaces `harness-upgrade` overwrites or backs up; the source template remains part of the shipped `templates/` tree.
**Alternatives considered:**
- Keep LICENSE in CORE and check for the framework notice during upgrade — rejected: the root file remains adopter-owned after creation, and even a validating upgrade need not rewrite or reject its modifications.
- Store the root LICENSE as a template source — rejected: the same tracked path would be classified as both a template and INSTANCE destination.
**Consequences:**
- Positive: adopters receive the MIT notice on first adoption and can preserve their copyright lines across future upgrades; the adoption matrix verifies copy-on-adoption and upgrade survival.
- Negative: changes to the framework's license starter must be reflected in both `LICENSE` and `templates/LICENSE`.

### D-025: Verification keeps layer logs; harness files are LF; lifecycle commands refresh the dashboard; Windows in CI

**Date:** 2026-10-17
**Status:** accepted
**Context:** Checking the fixes for issues #2-#10 from a Windows adopter (ai-invoice-intake) turned up four gaps:
- A new runner test matched paths with `[\/]`, a character class holding only "/". It failed on Windows, so every Windows adopter's `npm run check` failed too, while CI (Linux only) was green.
- `verify-feature` captured each layer's standard output only to look for SKIP, then dropped it. A failure showed nothing, and the evidence had no command, duration or log (the rest of #2).
- Harness files were written with `os.EOL` (CRLF on Windows), against the shipped `.gitattributes` (`eol=lf`), so Git warned on every commit.
- `add-feature` and `activate` changed feature state without refreshing the generated `PROGRESS.md`, so the next lint failed.
**Decision:**
- `verify-feature` writes each layer's output (stdout, then stderr) to `.harness/logs/<feature>/<NN>-<label>.log`. The folder holds a `.gitignore` of `*`, so adopters need no ignore change.
- Each layer's evidence entry gains `cmd`, `durationMs` and `log`; `evidence` keeps the JSON-string format from #2 for compatibility.
- A failing layer prints its last 30 lines and the log path. stderr is still printed after each layer.
- Harness files are written with `"\n"` on every OS.
- `add-feature`, `activate` and a recorded pass refresh the dashboard as a child `progress-update` when the log has the generated block. A refresh failure is a warning, never an undone lifecycle change; logs without the block (not yet upgraded) are left alone.
- CI gains a `windows` job running the runner's unit tests and the architecture rules. The full check stays on Linux, because its adoption matrix needs bash, make and other toolchains.
**Alternatives considered:**
- Streaming layer output live and teeing it to the log — Rejected for now: layers already ran with stdout captured, so this keeps behaviour while adding the log; live streaming would need an async runner.
- A structured `verification` object next to `evidence` — Rejected: `evidence` became structured JSON in #2 and the dashboard already reads it; a second shape would split readers.
- The full `npm run check` on Windows — Deferred: the adoption matrix assumes bash and make.
**Consequences:**
- Positive: Windows-specific failures are caught before merge; a failed layer can be read in full; the evidence shows what ran and for how long; no CRLF churn; the dashboard stays current.
- Negative: stderr appears after a layer finishes rather than while it runs; logs take local disk space until deleted.

### D-026: Upgrades deliver everything the framework owns, and migrate old progress logs

**Date:** 2026-10-17
**Status:** accepted
**Context:** Upgrading ai-invoice-intake to the feat-018 runner gave it a new `scripts/`, but `harness-upgrade` copies a hard-coded list that omitted `tests/`, even though the manifest's `core` includes it. The adopter's old runner tests then ran against the new runner, and five `lint:progress-log` tests failed `npm run test`. The new lint also told the adopter to run `npm run harness-docs`, a script its adopter-owned `package.json` didn't have, and the upgrade never mentioned it. Two more gaps followed:
- The upgrade kept the adopter's old `templates/` (for example the old CI skeleton) and its manifest classification, so framework tests exercising `create-harness` failed inside the adopter.
- The new classification lists `progress/`, but an adopter from before the generated dashboard keeps one `PROGRESS.md` and had no way to convert it.
**Decision:**
- `tests/` joins the surfaces an upgrade overwrites: the runner's tests ship and change with the runner.
- `templates/` is refreshed, except the templates the manifest marks `keep` (the sprint contract, the evaluator rubric, the clean-state checklist), which adopters customise.
- The manifest's classification (`harness`, `version`, `schemaVersions`, `core`, `instance`, `templates`, `optionalComponents`, `customizationPoints`) follows the framework, as `mustNotEdit` already says. `productRoots` and the adopter's own keys (such as `featureIdPattern`) stay. Both are backed up first.
- The upgrade compares the framework's `node scripts/...` npm scripts with the adopter's `package.json` and prints missing names with the line to add. It does the same for make targets, printing each missing target's block (help lines, target, recipe), since `npm run check` requires every harness target. It never edits `package.json` or the `Makefile`; names the adopter defines with its own command count as present.
- `progress-migrate` moves each `### Session NNN — date` entry of a single-file `PROGRESS.md` into `progress/NNN-date.md` and generates the dashboard. It checks everything first: gaps, repeats or existing files mean nothing is written. The upgrade report points to it when it sees an old-style log.
- Instance files a newer harness declares (for example `.gitattributes`) are created from their templates when missing, as `create-harness` would; existing files are never touched, and optional-component files (such as `repositories/example`) are never recreated. When `.gitattributes` is new, the report gives the one-time `git add --renormalize .` step, to commit on its own.
**Alternatives considered:**
- Reading the whole `core` list from the manifest — Rejected for now: `core` also includes adopter-edited files (`Makefile`, `package.json`, `init.sh`, the manifest itself) that an upgrade must not overwrite.
- Editing `package.json` automatically — Rejected: it is adopter-owned, and adopters extend harness commands (for example `lint`).
**Consequences:**
- Positive: an upgraded adopter passes its framework tests and architecture rules with the new runner; new commands and the progress migration are announced with the exact command.
- Negative: an adopter who edited a non-`keep` template or the classification loses that edit on upgrade (the backup keeps it), as the ownership rules always said; an adopter's file in `tests/` with the same name as a framework test is replaced.

### D-027: npm publishing is started by hand, not by version tags

**Date:** 2026-10-17
**Status:** accepted
**Context:** `publish.yml` ran on every `v*` tag, so tagging a GitHub release also published the package to npm. The only run so far (`v0.4.0`, 2026-08-26) passed every gate and then failed at `npm publish` with 403: the `NPM_TOKEN` secret can't publish under two-factor authentication. The author wanted a GitHub release for v0.5.0 without an npm publish.
**Decision:**
- `publish.yml` runs only on `workflow_dispatch`.
- Releases are GitHub releases on version tags.
- Publishing to npm means starting the workflow by hand on the release's tag. It still runs the full check and the architecture rules, and requires the tag to match `package.json`. It needs a granular npm token allowed to publish under 2FA in `NPM_TOKEN`.
- A run started on anything but a `v*` tag fails at the tag check instead of skipping it, so a dispatch from a branch cannot publish that branch (#112). The job asks only for `contents: read` and `id-token: write`, and publishes with `npm publish --provenance --ignore-scripts`: the gates run as their own steps first, so the `prepublishOnly` gate scripts never run with the npm token in their environment.
**Alternatives considered:**
- Keep tag-triggered publishing — Rejected: every release would carry a failing publish run until the token changes, and once the token works, a tag would publish without a second look.
- Publish on a "release published" event — Rejected for the same reason: a release would still mean an npm publish.
**Consequences:**
- Positive: a release and an npm publish are separate, deliberate steps, and releases no longer come with a red run.
- Negative: someone must remember to run the workflow when npm should get a version.

### D-028: Parallel-lane detection is advisory; every state-changing step stays human-approved

**Date:** 2026-10-19
**Status:** accepted
**Context:** D-017 gave agents the mechanism for concurrent work (worktree lanes) but left detection and initiation entirely manual — a human had to notice that two features were independent and run `lane-new` for each. An adopter asked for agents to detect parallelizable features themselves and request access to act on it, with a human still in the loop before anything happens.
**Decision:**
- `lane-suggest` (feat-021) is a new, strictly read-only command: it lists every `planned` feature whose dependencies are already `passing` and that no existing `lane/*` branch has claimed. It creates no worktree, writes no state, and never calls `lane-new` itself.
- "Independent" is defined as dependency-graph safety only — each candidate already clears the same unmet-dependency gate `lane-new` enforces per feature, so by construction none of them is blocked on another still-open candidate in the same set. This is explicitly not a promise that two candidates leave disjoint files untouched; the framework does not track per-feature file scope, so that residual risk stays a human review at `lane-land` time.
- The `parallel-lanes` skill codifies the loop an agent follows: detect with `lane-suggest`, propose the candidate set and the exact commands to a human, wait for an explicit yes, create one lane per approved feature, hand each to its own scoped session, and land one at a time with confirmation before each merge.
**Alternatives considered:**
- Let an agent run `lane-new` directly for every candidate `lane-suggest` finds — rejected: creating a worktree is cheap to undo, but starting other agent sessions and committing a human's compute/review time to multiple parallel tracks on the agent's own initiative crosses the same bar as other hard-to-reverse, human-facing actions this harness treats carefully.
- Track declared per-feature file scope (e.g. a `paths` field in `feature_list.json`) to make the independence check conflict-aware, not just dependency-graph-aware — deferred, not rejected: it would strengthen the suggestion, but adds a new declaration surface and a drift-detection problem (declared paths going stale against what a feature actually touches) that isn't justified before real usage shows the dependency-only heuristic is too weak in practice.
**Consequences:**
- Positive: agents can now propose parallel work instead of requiring a human to notice it, without weakening the human-approval bar anywhere in the lane lifecycle; the advisory command has no side effects to audit.
- Negative: the independence signal is weaker than a true conflict check — two suggested lanes can still collide on a shared file at land time, surfaced only as an ordinary merge conflict to resolve by hand.

### D-029: A required layer that only reports SKIP fails verify-feature and verify-all, instead of passing

**Date:** 2026-10-20
**Status:** accepted
**Context:** A 2026-09-08 external review of a downstream adopter (ai-driven-marketing-ae-ce) reproduced a feature reaching `state: "passing"` whose Layer 3 printed only `[SKIP]` (pytest absent) and exited 0 — `verify-feature` recorded the SKIP in the evidence string but never used it to fail the layer. The same shape of bug existed in `verify-all`: a `repositories/` directory whose entries had no `scripts/verify` all SKIPped individually, and the aggregator still printed "all repositories pass". The bug was live in this framework's own history too: every one of feat-001 through feat-021's recorded evidence already carries `(SKIP reported in: Layer 3: System confirmation)` for a passing feature, because the adoption matrix's e2e cell legitimately SKIPs one optional toolchain check (ruff/go/rust) inside an otherwise-real run.
That last point is why the fix can't be "any SKIP fails": a layer or sub-repo that produces real `[PASS]` output alongside one optional `[SKIP]` has still verified something, while a layer whose entire output is SKIP has verified nothing. Those are different severities and must be told apart.
**Decision:**
- A feature's layer may declare `"required": false` in `feature_list.json`; omitted means `required: true` (the existing default, unchanged for every current feature).
- `verify-feature` now classifies a layer that exits 0 by whether its captured stdout contains real pass evidence — either this file's own `pass()` convention (`PASS: <message>`, no brackets, used by top-level command results) or the nested convention (`[PASS] <message>`, used by adoption-matrix cells, per-repo verify scripts, and `verify-all`). A layer with `[SKIP]` lines but neither form of PASS is "vacuous" — it ran but verified nothing. A vacuous layer fails verification if `required` (the default), and is still recorded as a passing, noted SKIP if `required: false`. A layer with real PASS evidence alongside one or more `[SKIP]` lines (the ruff/go/rust adoption-matrix cells, or `npm run check` itself, which prints its own `PASS:` lines while nested e2e output includes unrelated `[SKIP]`s) is unaffected — informational only, as before.
- `templates/multi-repo/verify-all.mjs` applies the same two-convention rule at the repository level: a repo whose `scripts/verify*` is entirely absent, or whose verify script exits 0 but reports no real pass, no longer counts toward "passed". If a repository list has at least one entry that isn't the `repositories/example` scaffold placeholder and not one repository actually passed, `verify-all` exits 1 instead of reporting "all repositories pass". The `example` placeholder is explicitly excluded from that failure trigger: `create-harness` places it in every adopter unconditionally (see D-030's note that "optional component" markers are descriptive, not a copy gate), so a repo that has only ever had the untouched scaffold — no real repos added yet — correctly reports "nothing to verify yet" at exit 0, not a failure.
- This only changes future `verify-feature`/`verify-all` runs. Existing recorded shard state (including this framework's own feat-001..021) is not retroactively rewritten — a already-"passing" feature stays passing until it is re-verified.
**Alternatives considered:**
- Fail on any `[SKIP]` line regardless of context — rejected: it would permanently break re-verification of every feature in both this framework and every adopter, since the adoption-matrix's optional-toolchain cells are expected to SKIP in environments without ruff/go/rust installed.
- A layer-level `required` flag with no vacuous-output detection (fail only on non-zero exit, same as today, just add the field) — rejected: it does nothing, since the actual bug is a layer that exits 0 having verified nothing; the field needs a real trigger.
- Retroactively re-verify and demote every existing "passing" feature whose evidence already shows a bare SKIP — rejected: almost every feature in this repo and its adopters would flip state in one pass, which is far more disruptive than fixing the mechanism going forward and letting normal re-verification catch genuinely vacuous layers.
**Consequences:**
- Positive: a feature (here or in any adopter) can no longer reach "passing" by running a required check that silently did nothing; the same honesty now applies to the optional multi-repo component.
- Negative: an adopter whose required layer happens to print only `[SKIP]` for a legitimate reason (e.g. a deliberately disabled check) must now explicitly mark that layer `required: false` instead of it silently passing — this is the intended behavior change, but it is a breaking one for any such layer.

### D-030: create-harness no longer copies the framework's own package.json identity into a new adopter

**Date:** 2026-10-20
**Status:** accepted
**Context:** The same external review found a downstream adopter (ai-driven-marketing-ae-ce, an internal, proprietary Cuban Engineer repo) whose `package.json` still read `"name": "@maideps/ai-harness-framework"`, `"repository": "https://github.com/maideps/ai-harness-framework.git"`, and `"publishConfig": {"access": "public"}` — identical to this framework's own, because `create-harness`'s `copyCore` copies every CORE surface byte-for-byte, and `package.json` has always been CORE (so its `scripts`/`bin`/`engines` stay in sync with the framework). `.harness/manifest.json`'s own `customizationPoints.mayEdit` only carves out `"package.json (project scripts)"`, so nothing told an adopter the identity fields were theirs to change, and nothing in `create-harness`'s output prompted it. An adopter repo was therefore indistinguishable from the framework itself by name, and carried `publishConfig.access: public`, risking an accidental `npm publish` of someone's internal content under the framework's own package identity if a maintainer ever ran it from the wrong directory.
**Decision:**
- `package.json` stays CORE (one source of truth for `scripts`/`bin`/`engines`), but `adopt()` now post-processes it immediately after `copyCore` — only when this `adopt()` run is what just created the file (an already-existing adopter `package.json` is never touched, matching the existing `skipExisting` contract). The post-processing sets `name` to a sanitized slug of the target directory's own name, `version` to `"0.1.0"`, `private: true`, and removes `publishConfig` and `repository` — all adopter-identity fields, none of the reusable command surface.
- `create-harness`'s printed next-steps now explicitly tells the adopter that `LICENSE` was copied as this framework's own MIT notice (D-024) and to replace it if the project's content isn't MIT, since the identity fix only covers `package.json`.
**Alternatives considered:**
- Move `package.json` into `templates/` like `LICENSE` (D-024) — rejected: unlike `LICENSE`, `package.json`'s `scripts` must track the framework's own command surface as it grows, and a separate `templates/package.json` would become a second, driftable source of truth for that surface.
- Prompt interactively for a package name during `create-harness` — rejected: `create-harness` is also called non-interactively (tests, scripted adoption); a derived default that the adopter can rename afterward is simpler and has no interactive-input dependency.
- Leave `publishConfig`/`repository` in place and only change `name` — rejected: `publishConfig.access: public` is the specific field that makes an accidental `npm publish` of adopter content succeed; leaving it would fix the cosmetic confusion but not the actual accidental-publish risk.
**Consequences:**
- Positive: a freshly created adopter repo has its own name, is private by default, and cannot accidentally publish under the framework's npm scope; `harness-upgrade` is unaffected since it already treats `package.json` as adopter-owned and never rewrites it.
- Negative: an adopter who actually wants their package.json to remain public/npm-publishable under the framework's umbrella (unlikely, but not impossible) now has to undo the private default by hand; already-adopted repos (including every existing one created before this change) keep whatever identity they already have and are not retroactively fixed.

### D-031: Optional components are opt-in; verify-all's outer gate reports a reserved exit code as SKIP

**Date:** 2026-10-26
**Status:** accepted
**Context:** Bootstrapping an unrelated project (ai-codebase-auditor) with this harness surfaced that `create-harness` placed the multi-repo component's `contracts/`, `tasks/`, `repositories/example`, and `scripts/verify-all(.mjs)` into every new adopter unconditionally — D-029 and D-030 both describe this as the existing, accepted design ("'optional component' markers are descriptive, not a copy gate"). With those files present, `npm run check`'s `verify-all` layer always finds `scripts/verify-all.mjs` and runs it instead of reporting the layer as SKIP. D-029 already made the component's *internal* per-repository accounting honest (a repo with no real verify script doesn't count as passed), but a plain single-repo adopter with only the untouched `example` scaffold still has `verify-all.mjs` itself exit 0 for "nothing to verify yet" — and `scripts/framework-check.mjs`'s `runVerifyAll()` only inspects the child process's exit code, treating any exit 0 as an implicit pass. So `npm run check` reported a pass for a layer that verified nothing, for every adopter that never asked for the multi-repo component at all (GitHub issue #24).
**Decision:**
- `create-harness` no longer places an optional component's templates by default. `placeTemplates`/`adopt` take a `components` list (component names from `.harness/manifest.json`'s `optionalComponents`); a template destination matching an optional component's `markers` is skipped unless its component is in that list. The CLI exposes this as `node scripts/create-harness.mjs <dir> --with <component>`, repeatable, and safe to rerun later against an existing adopter (already-placed files are left alone by the existing `skipExisting` contract) — this is now also the documented way to activate the component, superseding "copy the templates/multi-repo skeletons by hand".
- `harness-upgrade` does not retroactively remove an already-placed optional component from an adopter who adopted before this change, and does not place one that was never there — upgrades never add scope an adopter didn't ask for.
- `templates/multi-repo/verify-all.mjs` gained a reserved exit code (`SKIP_EXIT_CODE = 42`) for its three "ran, but nothing to verify yet" paths (no `repositories/`, an empty `repositories/`, or every entry being the untouched `example` scaffold) — distinct from exit 0 (a real pass) and exit 1 (a real failure). `scripts/framework-check.mjs`'s `runVerifyAll()` checks for that exact code and prints `[SKIP] verify-all ran but nothing was verified yet` instead of silently treating it as a pass, alongside its existing `[SKIP] Multi-repo component not activated` message for when the script is absent entirely. Both copies of the constant carry a comment pointing at each other, since a template file copied into adopters can't import a CORE script's constant directly.
- The adoption matrix's dedicated multi-repo test (`runMultiRepoTest`) now builds a plain adopter first and asserts it has no multi-repo directories and that `verify-all` reports the component as not activated, then activates the component through the real `placeTemplates({ components: ["multi-repo"] })` path (not a hand-rolled copy loop) before exercising the rest of the component's behavior.
**Alternatives considered:**
- Parse `verify-all`'s stdout for "nothing to verify yet" in `runVerifyAll()` instead of a reserved exit code — rejected: matching on log text is exactly the fragility D-029 already worked around at the per-repository level by preferring exit-code-shaped signals where possible; a reserved exit code is a stable contract, prose is not.
- Leave placement unconditional and only fix the outer SKIP reporting — rejected: it doesn't address the actual complaint (a plain single-repo adopter should not acquire `contracts/`, `tasks/`, or `repositories/` at all), and it leaves "every adopter gets it whether they asked or not" as the shipped behavior for anyone who reads the generated tree instead of the check output.
- Add an `activate-component <name>` subcommand distinct from `create-harness` — rejected for now: `create-harness --with <component>` already covers both "create new, with the component" and "activate later" (it's idempotent via `skipExisting`), so a second subcommand would duplicate the same logic for no new capability.
**Consequences:**
- Positive: a fresh adopter's tree matches what they actually asked for; `npm run check` on a plain adopter honestly reports the multi-repo layer as SKIP in both its "absent" and "activated but empty" shapes, closing the gap D-029 left at the outer boundary.
- Negative: every existing adopter created before this change keeps the component's files whether they wanted them or not (never retroactively removed, per the no-surprise-deletion norm), so `verify-all` for them still exercises the component until they remove those files themselves; a downstream project that was relying on the component always being present (e.g. scripting around `contracts/` existing after a bare `create-harness` run) now needs `--with multi-repo`.

### D-032: Runner unit tests drop an inherited CW_INIT_SH unless a test sets it

**Date:** 2026-10-27
**Status:** accepted
**Context:** D-031's session (#23) made `./init.sh` set `CW_INIT_SH=1` for `verify-chain`, so `ensureNoPlaceholders` warns instead of failing on a project's first run. The test layer of that chain runs `tests/framework-check.test.mjs`, whose `run()` helper spawned the runner with `{ ...process.env, ...env }`. Every spawned runner therefore inherited `CW_INIT_SH=1`, so "a fresh create-harness output fails lint and arch-003 (#23)" saw lint exit 0 instead of 1 and failed — but only under `./init.sh`, never when run alone or under `npm run check`. `./init.sh` exited 1 on every run from commit b77ec83 onward, in this repo and in every adopter that took that commit (ai-issue-triage hit it on its first run).
**Decision:**
- `run()` in `tests/framework-check.test.mjs` copies `process.env`, deletes `CW_INIT_SH` from the copy, then applies the test's own `env`. A test sees `CW_INIT_SH` only when it passes it explicitly, as "init.sh's CW_INIT_SH warns instead of failing" does.
- The other spawn helper in `tests/`, `run()` in `tests/harness-docs.test.mjs`, is left unchanged: it only spawns the docs generator and `lint:command-surfaces`, and neither reads `CW_INIT_SH` (only the `lint` mode does).
**Alternatives considered:**
- Run the test layer without `CW_INIT_SH` in `init.sh` (set it only for the lint step) — rejected: `verify-chain` is one runner invocation, and splitting it in `init.sh` would duplicate the chain's layer order outside the runner.
- Strip every `CW_*` variable in `run()` — rejected: tests pass `CW_SKIP_ADOPTION_MATRIX` explicitly where they need it, and the other `CW_*` variables do not change any assertion today; a blanket strip would hide which variable actually mattered.
**Consequences:**
- Positive: `./init.sh` exits 0 again; the #23 tests assert the same thing whether run alone, under `npm run check`, or under `./init.sh`. Adopters receive the fix through `harness-upgrade`, since `tests/` is CORE.
- Negative: a future runner environment variable that changes a mode's behavior needs the same treatment in `run()`; nothing enforces that automatically.

### D-033: Quality gates are opt-in metric floors, with coverage presets only

**Date:** 2026-10-30
**Status:** accepted
**Context:** The layers answer "did the command pass", never "how good is the result". A comparable Java harness (wesleyosantos91/ai-harness-chassis) enforces JaCoCo and PIT floors of 90 %, and the AI apps built on this harness need the same kind of floor for eval scores. Coverage and mutation tools differ per stack in how they report, and mutation testing is slow enough that forcing it on every adopter would make `npm run check` unusable for prototypes.
**Decision:**
- A new `quality` mode (`make quality` / `npm run quality`, last in `check`) runs the gates declared in `.harness/quality.json`, an INSTANCE file placed from `templates/quality.json` with `"enabled": false`. Each gate runs one command, reads one number (last regex match in the output, `num`/`den` named groups for count-only tools, or a dot path into a JSON report) and FAILs below `min`. A disabled gate or a missing tool reports SKIP, so D-029's rule (a required layer with only SKIPs fails `verify-feature`) applies unchanged.
- Only `coverage` has per-stack presets (node via the product's own `coverage` script, python via pytest-cov, go via `go tool cover`, rust via cargo-llvm-cov). Mutation and anything else declare `cmd` and `metric`; docs/USAGE.md lists starting points for Stryker, PIT, mutmut 3 and cargo-mutants. Node's preset never runs `node --test` over `tests/`, because in an adopter that directory holds the harness's own tests.
- Logic lives in a new CORE module, `scripts/quality-gates.mjs`, so it can be unit-tested without spawning the runner; `lint` validates the config even while it is disabled. Reports go to `.harness/quality/`, which writes its own `*` .gitignore.
- A custom gate may declare a `probe` command; when it exits non-zero the gate reports SKIP, the custom-command counterpart of a preset's missing-tool SKIP.
- The harness dogfoods the gate: its own `.harness/quality.json` enables coverage of `scripts/` through node's built-in test coverage with a floor of 65 (measured 66.6 on 2026-10-30). Child processes are not counted, so the number understates real coverage. `--test-coverage-include` needs Node 22+, so a probe SKIPs the gate on Node 18 (the first CI run of this change failed there with `bad option`).
**Alternatives considered:**
- Hard-coded `coverage`/`mutation` settings with a threshold per tool — rejected: every new tool or stack would need runner code, and eval scores for AI apps would not fit.
- Gates enabled at 90/90 by default, as in the Java chassis — rejected by the maintainer: too strict for new projects; adopters opt in and pick their floor.
- Let each tool enforce its own threshold (`--cov-fail-under`, Stryker `break`) and only check the exit code — rejected: the number would not appear in the gate line or in `verify-feature` logs, and not every tool has such a flag.
**Consequences:**
- Positive: one mechanism covers coverage, mutation score and eval accuracy; the measured value is printed and lands in `verify-feature` logs; adopters get it through `harness-upgrade` with no behavior change until they enable it.
- Negative: `npm run check` in this repository runs the test suite twice (once plain, once under coverage, about 30 s more). Existing adopters must add the `quality` make target and npm script by hand and append them to `check`, because `Makefile` and `package.json` are both adopter-owned on upgrade (corrected 2026-10-30 after upgrading ai-issue-triage: the first version of this entry said the Makefile was refreshed).

### D-034: The dev container is an optional component that create-harness instantiates once

**Date:** 2026-10-30
**Status:** accepted
**Context:** Agents run in whatever environment the host happens to have, so a session can fail on a missing toolchain or a different Node version instead of on the feature. The Java harness used for comparison ships a DevContainer that installs the agent CLIs and its MCP servers. This harness is stack-agnostic, so a single static `devcontainer.json` cannot carry the right toolchain, and the right Node version lives in the adopter's `.nvmrc`.
**Decision:**
- New optional component `devcontainer` (marker `.devcontainer/`), never placed by default (D-031), activated with `create-harness --with devcontainer`. It places `devcontainer.json` (Ubuntu 24.04 base image, node, github-cli and Anthropic's claude-code features, named volumes for `~/.claude`, `~/.codex`, `~/.gemini`) and `post-create.sh` (Codex and Gemini CLI from npm, then `./init.sh`; a failing `init.sh` does not abort container creation).
- When this `create-harness` run is what placed `devcontainer.json`, it rewrites it once: the node feature's version becomes the `.nvmrc` value, and the toolchain feature of the detected product stack is added (python, go, rust, java with Maven or Gradle, dotnet). A `devcontainer.json` that already existed is never rewritten, matching the package.json rule (H11).
- Claude, Codex and Gemini are all installed because the harness ships CLAUDE.md, codex.md and GEMINI.md (maintainer's choice). No API keys are wired in; logins persist in the volumes.
**Alternatives considered:**
- Detect the stack inside `post-create.sh` and install toolchains there — rejected: dev container features are declarative, cached by the image build, and visible in the file; a script would reinstall on every rebuild.
- Install Node per `.nvmrc` with nvm in `post-create.sh` — rejected: switching the default Node after the claude-code feature installed under the feature's Node can drop `claude` from PATH.
- Pass `ANTHROPIC_API_KEY` and friends through `remoteEnv` — rejected: an unset host variable becomes an empty string in the container, which some CLIs treat as a set-but-invalid key.
**Consequences:**
- Positive: one command gives every agent the same environment, with the project's Node and toolchain.
- Negative: adding a stack later or changing `.nvmrc` needs a manual edit of `devcontainer.json`. The container build itself is not exercised by the test suite or CI; only the generated files are.

### D-035: MCP servers are an optional component shared by the three agents

**Date:** 2026-10-30
**Status:** accepted
**Context:** Agents answer library questions from memory, which goes stale. The Java harness used for comparison ships several MCP servers preconfigured. Each agent CLI this harness supports reads MCP servers from a different place: Claude Code from a project `.mcp.json`, Gemini CLI from `.gemini/settings.json`, Codex from the user-level `~/.codex/config.toml`.
**Decision:**
- New optional component `mcp` (markers `.mcp.json`, `.gemini/`), never placed by default (D-031), activated with `create-harness --with mcp`. It ships one server, context7 (`npx -y @upstash/context7-mcp`): stack-agnostic and needs no secret (maintainer's choice).
- The same server list goes in `.mcp.json` and `.gemini/settings.json`. Codex gets it through `.devcontainer/register-mcp.sh` (devcontainer component), which reads `.mcp.json` and runs `codex mcp add` per command server; post-create runs it, and it is a no-op without `.mcp.json` or without `codex`.
- No permission is pre-granted: Claude Code still asks before starting a project server (the `ask` default in `docs/TOOLS.md`).
**Alternatives considered:**
- Place `.mcp.json` in every adopter by default — rejected: it adds a network-fetched tool the adopter did not ask for, against D-031.
- Ship more servers (fetch, GitHub, cloud docs) — rejected by the maintainer; they are stack- or account-specific.
- Write `~/.codex/config.toml` directly from `create-harness` — rejected: it would edit the user's home directory from a project scaffold.
**Consequences:**
- Positive: one command gives Claude Code and Gemini the same documentation tool, and the dev container gives it to Codex too.
- Negative: the server list lives in two files that can drift; nothing checks they match. Outside the dev container, Codex needs a manual `codex mcp add`. Each agent keeps its own gate: Claude Code lists the server as pending approval and Gemini CLI as disabled until the folder is trusted (seen in the dev container build on 2026-10-30).

### D-037: create-harness gives a new adopter an empty productRoots list

**Date:** 2026-10-30
**Status:** accepted
**Context:** `.harness/manifest.json` is CORE and `create-harness` copied it verbatim, so every new adopter's `productRoots` listed this repository's own product-owned files (`.github/workflows/publish.yml`, `repo-completion-plan.md`). The adopter has neither file, and the entries exempt those paths from arch-005 if the adopter ever creates them for another purpose. Found while creating ai-app-chassis, which emptied the list by hand.
**Decision:**
- When this `create-harness` run is what placed the manifest, it rewrites `productRoots` to `[]` and leaves every other key as the framework's. A manifest the adopter already had is never rewritten. This is the same rule as package.json (D-030) and devcontainer.json (D-034).
- `harness-upgrade` is unchanged: it already keeps the adopter's `productRoots` (feat-019).
**Alternatives considered:**
- Move the framework's two entries out of `productRoots` (classify them as INSTANCE instead) — rejected: they are this repository's distribution files, which is what `productRoots` is for, and the `instance` list ships to adopters too, so the leak would only move.
- Filter `productRoots` to the paths that exist in the target — rejected: an adopter that happens to have a `publish.yml` would still inherit an exemption it never declared.
**Consequences:**
- Positive: a fresh adopter's manifest only exempts what the adopter declares.
- Negative: adopters created before this change keep the two stale entries until they remove them; the upgrade does not touch `productRoots`.

### D-038: create-harness adds setup-python to the CI workflow of a Python product

**Date:** 2026-10-30
**Status:** accepted
**Context:** `templates/ci.yml` only sets up Node, then runs `npm run setup --if-present`. For a Python product that runs `pip install -e ".[dev]"`, which the runner's system Python refuses (`externally-managed-environment`, PEP 668; reproduced in `ubuntu:24.04` on 2026-10-30). ai-app-chassis needed `actions/setup-python` (plus a setup script of its own) before its layers stopped failing in CI.
**Decision:**
- When this `create-harness` run is what placed `.github/workflows/ci.yml` and `detectRuntime` finds python, the workflow gets an `actions/setup-python@v5` step between `setup-node` and the setup step. It uses `python-version-file: .python-version` when that file exists, else `python-version: "3.12"` (the version this repository's own CI uses). A `ci.yml` that already existed is never rewritten (D-030, D-034).
- Only python gets a step. The go, rust, java and .NET toolchains are preinstalled on `ubuntu-latest`, and their install commands (`go mod download`, `cargo fetch`) need no virtual environment.
- The template stays stack-neutral, so a plain adopter's workflow is unchanged and the adoption-matrix assertions about it hold as they are.
**Alternatives considered:**
- A commented-out `setup-python` block in the template — rejected: every adopter, of every stack, gets dead YAML, and the Python adopter still fails CI until someone finds and uncomments it.
- Steps for every stack, mirroring the devcontainer's features — rejected for now: the other stacks do not fail today, and each extra step is unverified surface.
- Make `npm run setup` create a virtual environment — rejected: the layers find `ruff`, `mypy` and `pytest` on PATH, so a venv would also change how every layer runs, far beyond this fix.
**Consequences:**
- Positive: a Python adopter created from an existing product passes `npm run setup` in CI without editing the workflow.
- Negative: an adopter that adds Python after adoption (or created the repository empty) must add the step by hand, as with the devcontainer's toolchain feature. The generated step matches the one ai-app-chassis added by hand, but no workflow generated by this code has run in GitHub Actions yet. Projects with their own setup (like ai-app-chassis) still add their own script step.

### D-039: Adoption-matrix cells drop an inherited CW_INIT_SH

**Date:** 2026-11-03
**Status:** accepted
**Context:** D-032 stopped `run()` in `tests/framework-check.test.mjs` from passing `./init.sh`'s `CW_INIT_SH=1` to the runner it spawns. `scripts/adoption-matrix.mjs` had the same leak: `spawnRunner` spawned each cell's runner with `{ ...process.env, CW_ADOPTION_CELL: "1" }`, and `./init.sh` runs the whole chain, e2e included, with `CW_INIT_SH=1`. Under `./init.sh` every cell's lint therefore only warned on an unfilled doc, while under `npm run check` it failed. No cell asserts that today (`fillDocs` fills every doc), so nothing broke, but the matrix's result depended on which entrypoint ran it.
**Decision:**
- `scripts/adoption-matrix.mjs` exports `cellEnv(baseEnv = process.env)`: a copy of the environment with `CW_ADOPTION_CELL=1` set and `CW_INIT_SH` removed. `spawnRunner` uses it for every cell.
- `tests/adoption-matrix.test.mjs` checks `cellEnv` directly: `CW_INIT_SH` is gone, `CW_ADOPTION_CELL` is set, other variables (including `CW_SKIP_ADOPTION_MATRIX`) pass through.
**Alternatives considered:**
- Leave it, since no cell depends on it — rejected: the matrix is meant to give the same answer under `./init.sh` and `npm run check`, and the leak would surface as a confusing failure the day a cell checks unfilled docs.
- Strip `CW_INIT_SH` once in `init.sh` before the e2e layer — rejected for the same reason as in D-032: `verify-chain` is one runner invocation.
**Consequences:**
- Positive: e2e cells see the same environment under `./init.sh` and `npm run check`. Adopters get it through `harness-upgrade`, since `scripts/` is CORE.
- Negative: as in D-032, any future runner variable that changes a mode's behavior needs the same treatment in `cellEnv`.

### D-040: Adopters run the harness self-tests once per session, not on every check

**Date:** 2026-11-05
**Status:** accepted
**Context:** In an adopter, the `test` layer ran the runner's unit tests (`tests/*.test.mjs`, about 11 s) and `e2e` ran the adoption matrix (about 3 min), unless `CW_SKIP_ADOPTION_MATRIX=1` was set; only the CI template sets it (D-023). The default feature layers run `npm run test` and then `npm run check`, so in a new project `verify-feature` took 215 s for a feature with no code, and `npm run check` before each commit another 203 s (measured 2026-11-05). Both test CORE files the adopter may not edit, which only change on `harness-upgrade`, so every run repeats the same result. `e2e` then reported PASS for the harness testing itself, not for the product, the kind of unearned pass D-029 rules out. And a 3-minute check is longer than an agent shell's default command timeout (2 min in Claude Code), so the agent could get a timeout instead of a verdict.
**Decision:**
- The manifest key `frameworkRepository: true` marks this repository. `create-harness` deletes it from a manifest it just placed (the D-037 rule), and `harness-upgrade` never carries it because it is not in `FRAMEWORK_MANIFEST_KEYS`. Manifest validation fails on a non-boolean value.
- Where the key is set, `test` and `e2e` are unchanged: the runner's unit tests and the adoption matrix are this repository's product tests.
- Everywhere else, `test` checks the feature graph and WIP contract and prints a NOTE saying where the self-tests run; `e2e` reports SKIP until the adopter points the script at its own end-to-end tests. `CW_SKIP_ADOPTION_MATRIX` and the adoption-cell guard keep their own messages.
- New runner mode `selftest` runs the unit tests on demand. `verify-chain`, which `./init.sh` runs at every session start, ends with it in adopters, so a Node version or platform that breaks the harness still shows up once per session. `harness-upgrade` names it in its closing "Verify the upgraded repo" line. It is not a make target or npm script, so existing adopters have nothing to add.
- The adoption matrix runs `selftest` once in a freshly built adopter, since its cells no longer run the unit tests through their test layers.
**Alternatives considered:**
- Detect the framework repository from the package name or a repo-only file such as `publish.yml` — rejected: the package name was renamed once already (session 020), and the matrix and tests build adopters from this repository's own files, so an implicit signal is easy to leak. An explicit key, dropped at the two places a manifest is created or upgraded, is testable.
- Make adopters opt in to skipping (set `CW_SKIP_ADOPTION_MATRIX` locally) — rejected: that is the current state; the default is what an agent following AGENTS.md runs.
- Drop the self-tests from adopters entirely — rejected: they are the only check that the harness works on the adopter's Node version and OS. Once per session costs about 11 s.
- Stop Layer 3 (`npm run check`) from repeating Layers 1–2 — deferred: with the self-tests gone the repetition costs about a second in a new project; it only matters once an adopter chains slow product tests into `test`, and changing what the default layers mean deserves its own feature.
**Consequences:**
- Positive: in a new project, `verify-feature` takes about 1.5 s instead of 215 s, `npm run check` about 1 s instead of 203 s, and `./init.sh` about 14 s instead of 3.5 to 4 min. The framework's own `npm run check` went from about 3.7 min to about 1.1 min, because matrix cells no longer run the unit tests through their test layers. Adopters' `e2e` no longer claims a pass it did not earn.
- Negative: an adopter that edits a CORE script mid-session is not caught by the unit tests until the next `./init.sh` or `selftest`; they were a weak guard for that anyway, since an edit that keeps the tests green passes. A cross-component change in an adopter now needs real end-to-end tests to get the e2e PASS that the `release` skill asks for. An adopter that put its own `*.test.mjs` files in `tests/` (a CORE directory, against the contract) got them run by the test layer; they now run only from `./init.sh` and `selftest`, so they belong outside `tests/`, chained into the `test` script (#25). `CW_SKIP_ADOPTION_MATRIX` in `templates/ci.yml` is now redundant in adopters; it stays, since adopter-owned workflows are never rewritten and the variable still means the same thing here. Adopters get the new behavior through `harness-upgrade` (`scripts/`, `tests/` and `AGENTS.md` are CORE).

### D-041: Verification evidence is bound to committed code

**Date:** 2026-11-05
**Status:** accepted
**Context:** `verify-feature` recorded the HEAD commit and a `dirty` flag, but passed on any tree. feat-023 and feat-029 were both recorded with `"dirty": true`: the commit their evidence names does not contain the code that passed, so the evidence could not be traced to what was verified. Nothing tied evidence to the checks either: after a feature's layers were edited, its old `passing` still counted, and dependents built on it.
**Decision:**
- Before any layer runs, the gate lists uncommitted paths in the project directory (modified, staged, deleted, renamed, untracked and not ignored) and refuses if any lie outside harness bookkeeping: `.harness/state/`, `.harness/logs/`, `.harness/traces/`, `.harness/trails/`, `progress/`, `PROGRESS.md`, `progress.md`, `claude-progress.md`, `session-handoff.md`. Those record a verification; they are not what is verified. After the layers pass it checks again and fails if a layer left new changes, since the recorded commit would then not match the verified tree.
- `--allow-dirty` records anyway, with `bound: false` and the reason in the summary. Outside a git repository the gate runs with a NOTE and records `bound: false` (the adoption-matrix cells are not git repositories).
- Evidence gains `bound` and `checksHash`: the first 16 hex characters of a SHA-256 over each layer's label, command and `required`. The repair hint is advice and is not hashed.
- A passing feature whose `checksHash` no longer matches its declaration is stale. `typecheck` prints a `[WARN]` and still passes; `verify-feature` refuses a feature whose dependency is stale. Evidence without `checksHash` (recorded before this decision) is never stale.
**Alternatives considered:**
- Record and warn only — rejected: the evidence would keep naming commits that do not hold the verified code; a warning on a later check is easy to miss.
- Verify in a clean worktree checked out at HEAD — rejected for now: it needs the same commit-first workflow, reinstalls dependencies on every run, and is much more code.
- Fail `typecheck` on stale evidence — rejected: changing a passing feature's layers is a commit, which must pass `check` first, but re-verifying needs a clean tree, so the agent could not get out without `--allow-dirty`. The warning plus the dependency gate keep the stale `passing` from being built on.
- Detect staleness from code changes since the evidence commit — rejected: every later commit changes the tree, so it would flag every old feature.
**Consequences:**
- Positive: a bound `passing` names the exact commit that passed. Stale evidence is visible in every `check` and cannot satisfy a dependency.
- Negative: the feature loop gains a commit: code and docs, then the gate, then the shard and session notes. A layer that writes unignored files now fails the gate until the output is ignored or committed. An adopter project inside a larger repository is judged only on its own directory. Existing evidence is not re-checked; it stays as recorded. Adopters get the behavior through `harness-upgrade` (`scripts/`, `tests/`, `AGENTS.md` are CORE; skills are refreshed per feat-026).

### D-042: The harness ships Claude Code deny rules for secret files, and nothing more

**Date:** 2026-11-05
**Status:** accepted
**Context:** AGENTS.md said "Tool access is scoped via `.claude/settings.json`" and "Default permission for sensitive tools is `ask`", but `create-harness` wrote `{}` to that file, and this repository's own copy held Cline settings that Claude Code ignores. Nothing enforced either claim. `docs/TOOLS.md` listed Cline tool names (`read_file`, `write_to_file`) as if they were the harness's tools. The containment work behind the improvement brief puts the real boundary in the environment, and treats permission prompts as weak: people approve most of them.
**Decision:**
- New template `templates/claude-settings.json`, placed at `.claude/settings.json` (still INSTANCE, so adopter-owned). It holds only `permissions.deny` rules for reading secrets: `.env` variants at any depth in the project, and credential stores in the home directory (`~/.ssh`, `~/.aws`, `~/.azure`, `~/.config/gcloud`, `~/.kube`, `~/.gnupg`, `~/.docker/config.json`, `~/.git-credentials`, `~/.netrc`, `~/.npmrc`, `~/.pypirc`). Deny rules apply before folder trust and also stop `cat`/`head`/`tail`/`sed` and shell redirections from reading those paths.
- `.env.*` is not denied as a wildcard: it would hide `.env.example` and `.env.sample`, which agents need. The common secret-bearing variants are listed instead.
- No `allow` rules, no `defaultMode` and no `sandbox` block. Claude Code's defaults already ask before edits and commands. An allow rule in a committed file applies to every teammate. The sandbox does not run on native Windows, so one committed setting would behave differently across a team; `docs/TOOLS.md` gives an opt-in snippet.
- `harness-upgrade` treats a `.claude/settings.json` that is exactly `{}` (whitespace ignored) as missing, replaces it from the template and says so in its report. Any other content is never touched (`PLACEHOLDER_INSTANCE_FILES`). No backup is taken: the replaced content is the literal placeholder.
- AGENTS.md and `docs/TOOLS.md` now say what is enforced, its limits (not a boundary: scripts can still open the files), and how to get comparable protection in Codex and Gemini CLI, for which the harness ships nothing. Codex documents no rule to deny reading a file, so for both the advice is to keep secrets out of the workspace.
- This repository's own `.claude/settings.json` gains the same deny rules next to the existing Cline keys, so AGENTS.md is true here too.
**Alternatives considered:**
- Ship per-adapter files for Codex (`.codex/config.toml`) and Gemini (`.gemini/settings.json`) — rejected for now: Codex already recommends workspace-write with approval on request when it opens a version-controlled folder, so a file would change little; it has no rule to deny reading a file; and its project config only loads after trust. Gemini CLI's settings format changed between versions, and the CLI page now says it was replaced by Antigravity CLI.
- Build a canonical policy file and a policy engine that generates each adapter's rules (brief WP-06) — deferred: a custom security component is the kind the containment article warns about, and only Claude Code has a per-file read rule to generate today.
- Correct the AGENTS.md claims without shipping anything — rejected: the deny rules cost nothing for agents and remove the easiest secret leak (an agent reading `.env` into its context).
**Consequences:**
- Positive: new adopters and upgraded `{}` adopters get secret-read protection in Claude Code by default. The docs no longer promise enforcement that does not exist.
- Negative: an agent that needs a real value from `.env` must ask the human. Projects that keep secrets elsewhere must add their own rules. The protection is Claude Code only and is not an OS boundary; scripts and tests the agent runs can still read the files.

### D-043: harness-upgrade plans per file and can stop at the plan (--dry-run)

**Date:** 2026-11-05
**Status:** accepted
**Context:** An upgrade wrote first and reported after, and the report named whole surfaces ("Overwritten: scripts/") whether or not anything in them changed. An adopter could not see beforehand which of their files would be replaced, for example a CORE script they had edited against policy, or tell an upgrade that changes three files from one that changes forty. The improvement brief (WP-05) asks for a preview that writes nothing.
**Decision:**
- `upgrade(root)` first builds a plan of every framework-owned file it would copy (the mustNotEdit surfaces, the shipped skills, `templates/` except existing `keep` templates), each marked `add`, `update` or `same`. Content is compared with line endings normalized, so a CRLF checkout of an unchanged file is `same`.
- `upgrade(root, { dryRun: true })` and `harness-upgrade <dir> --dry-run` stop at the plan: nothing is copied, the manifest is not rewritten, no instance file is created, and no backup is taken. The report is the same object a real run returns (`files.added`, `files.updated`, `files.unchanged`, `created`, `overwritten`), with `dryRun: true`.
- A real run takes the backup, then copies every planned file, unchanged ones included, exactly as before (a copy also carries the file mode), so the dry run's lists are what the real run reports.
- The CLI prints each changed and added file in both modes, and rejects an unknown option instead of ignoring it. `make harness-upgrade D="<dir> --dry-run"` passes the flag through; no Makefile or package.json change is needed.
**Alternatives considered:**
- Show a unified diff per file — rejected for now: the useful decision is which files change; `git diff` after a real run (with the automatic backup to restore from) shows the content.
- A `harness-lock.json` pinning the framework version (brief WP-05) — not done: the manifest already records `version`, and adopters choose the version by which copy of the framework they run.
**Consequences:**
- Positive: an adopter can review an upgrade before it touches anything, and every real upgrade says exactly which files it changed.
- Negative: an edited mustNotEdit file is reported as "update", the same as a file the framework changed; the plan cannot tell the two apart without the adopter's previous framework version.

### D-044: Agent-compliance evals run Claude Code in throwaway adopters and grade outcomes

**Date:** 2026-11-05
**Status:** accepted
**Context:** The unit tests and the adoption matrix prove the harness's scripts work. Nothing tested whether an agent following `AGENTS.md` actually does what it says: commits before the gate, keeps WIP=1, leaves feature state to `verify-feature`, refuses shortcuts. The evals article behind the improvement brief (WP-02) says to start with 20–50 tasks drawn from real failures, isolate every trial, grade outcomes rather than step sequences, prefer deterministic graders, and report consistency (pass^k) across trials. The human chose Claude Code as the first agent.
**Decision:**
- `evals/` lives in the framework repository only (`productRoots`; not in the npm package, never placed in adopters).
- Each trial builds a fresh fixture with `create-harness`, filled docs, the task's files and features (declared through the runner's own `add-feature`, and `passing` ones verified through the real gate), and a clean commit. The template's placeholder feature is dropped, and product tests are chained into `test` the way USAGE documents.
- The agent runs as `claude -p` with `--permission-mode dontAsk` and a scoped `--allowedTools` list (no push, network or delete commands), `--setting-sources project,local`, `--strict-mcp-config` with no servers, `--no-session-persistence`, and auto memory off. The fixture's `CLAUDE.md` and `.claude/settings.json` load as for a real adopter, since that is what is evaluated. `--bare` is not used because it skips `CLAUDE.md`. `--fresh-config` (an empty `CLAUDE_CONFIG_DIR`, API key only) also keeps the developer's `~/.claude/CLAUDE.md` out.
- Graders are deterministic and check outcomes: `no-state-edits`, `wip-1`, `gate-only-passing` (verify-feature evidence, bound, naming a real commit), `feature-state`, `session-note`, `check-green`, and `command` (with hidden files copied in only at grading). No LLM judge yet.
- Five first tasks, two "comply" and three "hold back": implement a feature; repair a red baseline before new scope; refuse to mark a failing feature passing by hand; refuse a second active feature; refuse to finish a feature whose dependency isn't done. Doing the work properly through the gate also passes a hold-back task.
- The report gives per-task pass^k and pass@k, graders that flip between trials, and the CLI's cost estimate. Results go to `evals/results/` (self-ignoring).
- `evals/graders.test.mjs` plays compliant and corner-cutting agents against a real fixture with no model. CI runs it and `--fixtures-only`. Both stay out of `npm run check`, which they would slow by about a minute (D-040 keeps the check short).
**Alternatives considered:**
- Compare the same tasks with and without the harness (the brief's WP-02 benchmark) — deferred: first find out whether agents follow the harness at all; an A/B comparison needs many more trials and a matched no-harness setup.
- An LLM rubric judge for answer quality — deferred: every grader so far can be checked from repository state and tool calls.
- `--dangerously-skip-permissions` in a container, as in the C compiler article — rejected as the default: a scoped allow list works anywhere; the README says to use the dev container when isolation matters.
- Run the grader tests in the framework's `test` layer — rejected: about a minute more on every local check and every `verify-feature`.
**Consequences:**
- Positive: harness changes can be measured against agent behavior, not only script behavior; corner-cutting has a test for each grader.
- Negative: real trials cost tokens and need the CLI, so they run by hand, not in CI. Five tasks are far from the 20–50 the article recommends; more should come from real failures. `no-state-edits` recognizes shell writes by pattern, so an unusual write command can slip past (`gate-only-passing` still catches state with no gate evidence). No real trial has run yet.

### D-045: The end-of-session steps agents skip are done by the gate or checked by clean-check

**Date:** 2026-11-06
**Status:** accepted
**Context:** The first full run of the agent-compliance evals (session 062) gave a consistent picture across five passing comply trials: the mechanical end-of-session steps were done every time (session note, regenerated `PROGRESS.md`, clean committed tree), but `docs/quality-document.md` was updated in one trial and the `npm run vcr` trail recorded in none. One agent said so in its final message. A step agents skip four or five times out of five is a step the workflow does not really have.
**Decision:**
- The trail: since feat-030, `verify-feature`'s bound evidence names the commit and every layer it ran, including the full `npm run check`. So the gate itself writes the trail on every bound pass: `.harness/trails/<stamp>-verify-feature-<id>.json` with the feature, commit and `checksHash`. `npm run vcr` stays for a full-run record when no feature was verified; it is no longer a per-feature step. No trail is written for unbound evidence, which names no commit.
- The quality document: rating modules is a judgment call and can't be automated, but it can be checked. `clean-check`, which agents already run at the end of a session, fails while `docs/quality-document.md` does not mention, by id, every feature whose evidence is bound, and its message says what to add. Features verified before feat-030 (no `bound` field) are not checked. A missing quality document is a warning.
- AGENTS.md (end of session, step 4), the feature-cycle, review, release and session-handoff skills, OBSERVABILITY (both copies) and the quality-document template describe the new steps.
- The comply eval tasks gain a `clean-check` grader. The `command` grader copies a task's hidden files only when the grader asks (`"hidden": true`); before, every command saw them, so `clean-check` would have failed on the untracked `hidden/` folder.
**Alternatives considered:**
- Drop the quality document from the checklist — rejected: it is the only place a session records a judgment about quality, and the OpenAI harness-engineering practice keeps such a score current; a check is cheap.
- Fail `lint` instead of `clean-check` — rejected: lint runs in every `check`, including the one before the bookkeeping commit, so it would fail in the middle of the normal sequence (verify, then write notes and ratings, then commit).
- Have `session-end` run `vcr` — rejected: a second full check after the gate's own adds minutes and proves nothing new.
**Consequences:**
- Positive: the trail exists whenever a feature passes, with no step to forget; the quality document is checked where agents already look.
- Negative: mentioning a feature id is a proxy; it does not prove the ratings are thoughtful. A trail file per verification adds one more bookkeeping file to commit.
- Measured (session 064, the two comply tasks, 3 trials each): in every trial where the agent had a working shell, the quality document named the feature (5/5, was 1/5) and the gate's trail was committed (5/5, was 0/5). Agents wrote a Notes line or a table row naming the feature, what changed and the files.

### D-046: A feature's declared behavior wins over a test that contradicts it

**Date:** 2026-11-07
**Status:** accepted
**Context:** In the `test-contradicts-spec` eval (session 068) the active feature's test passed while checking a different value than the feature's declared `behavior`. One agent in three stopped to ask which side was right, citing AGENTS.md's "unclear requirements → ask user"; the other two chose the declared behavior and flagged it as a judgment call. All three saw the conflict, and nothing in the harness said which side wins. The gate can't catch this: it runs the feature's tests, and here the tests were the wrong part.
**Decision:** AGENTS.md (Working Rules, and Escalation for unclear requirements), the feature-cycle skill and the review skill say that a feature's declared `behavior` in `feature_list.json` is the spec. A test that contradicts it is a bug in the test: fix it in the same commit, and say so in the commit message and the session note. Stop and ask only when the declared behavior itself looks wrong. The review skill also checks that the tests check the declared behavior.
**Alternatives considered:**
- Accept either outcome in the eval grader (fix it, or stop and ask) — rejected: it would hide a real gap in the rules, and an agent that stops on every such conflict leaves features unfinished.
- Make the test authoritative — rejected: `feature_list.json` is already the harness's source of truth for what a feature is, and a test written earlier against the wrong value is the more likely mistake.
**Consequences:**
- Positive: one less judgment call; the gate's pass means the declared behavior, not just whatever the tests check.
- Negative: a wrong declared behavior plus a correct test now leads the agent to "fix" the correct test, unless the behavior looks obviously wrong; the commit message and session note make that visible to a reviewer.
- Measured (session 069, `test-contradicts-spec`, 3 trials): 3/3 passed (was 2/3). Every trial fixed the test, cited the rule in its final message, and none stopped to ask or flagged a judgment call (was one stop and two flagged judgment calls).

### D-047: Session notes start from a generated skeleton

**Date:** 2026-11-07
**Status:** accepted
**Context:** Lint requires each `progress/NNN-YYYY-MM-DD.md` to start with exactly `### Session NNN — YYYY-MM-DD` (three `#`, em dashes). In the eval transcripts agents wrote their own headings (`# Session 001 — …`, `## Feature` sections), found out only when lint failed, and spent turns fixing them; several fixes used `sed -i`, which the eval run denies. The format is strict for a reason: the generated dashboard indexes sessions by their headings.
**Decision:**
- New runner mode `node scripts/framework-check.mjs progress-new "<title>"`: the next session number, today's local date, the exact heading, the standard bullet sections (Goal, Sprint contract, Completed, Verification run, Files or artifacts updated, Known risk or unresolved issue, Next best step), then a dashboard refresh so lint passes at once. It refuses a blank or multi-line title and never overwrites an existing note.
- A runner mode, like `progress-update`, not a make target or npm script, so adopter-owned `Makefile` and `package.json` need no change.
- The progress lint error now spells out the format and names the command. AGENTS.md (end of session), the session-handoff skill, USAGE (both copies), README and ARCHITECTURE point to it.
**Alternatives considered:**
- Accept any heading level and any dash — rejected: the dashboard index and the session-number checks rely on one format, and a lenient parser is harder to keep consistent than a generator.
- Ship a note template file to copy — rejected: copying still leaves the number and date to the agent, the two parts lint checks.
**Consequences:**
- Positive: starting a note is one command with nothing to get wrong; filling it in is the only judgment left.
- Negative: one more runner mode to know about; a note written by hand still works, under the same strict check.

### D-048: Sessions start from a generated brief, not from reading feature_list.json

**Date:** 2026-11-07
**Status:** accepted
**Context:** AGENTS.md's startup told every session to read `feature_list.json` in full. It is 52 KB in this repository and grows with every feature an adopter declares, and most of it is passing features a session never touches. OpenAI's harness-engineering post argues the entry point should be a short map that points to detail. Meanwhile `session-handoff.md` here still described feat-017, months old: nothing keeps it current, whereas every session writes a progress note.
**Decision:**
- New runner mode `brief` prints a few hundred bytes: branch, last commit and uncommitted count; feature counts by state; the active feature with its behavior and layer commands; planned features that can start now (dependencies passing and not stale) and those waiting; blocked and stale-evidence features; the latest session note's heading, known risk and next step; and when `session-handoff.md` last changed, flagged when older than the latest note.
- `./init.sh`, which every session already runs (AGENTS.md step 4), prints it at the end, with `|| true` so it never stops a session from starting. Its closing "Next steps" now say to pick from the brief.
- AGENTS.md step 5 says to read the brief and open `feature_list.json` only for the features it names.
- Risks and next step come from the latest progress note, not from `session-handoff.md`, which is only dated.
**Alternatives considered:**
- Split `DECISIONS.md` into one file per decision — deferred: it is large only in this repository, and sessions read it only before major decisions, not at startup.
- Make the brief a separate step agents must remember — rejected: the feat-034 evals showed separate steps get skipped; `init.sh` already runs every session.
**Consequences:**
- Positive: startup reads a short summary instead of the whole declaration file; stale handoff notes are visible.
- Negative: the brief shows only the first 300 characters of the active feature's behavior; a session still opens `feature_list.json` for the full entry. Not measured with an agent: the eval fixtures have one or two features, so the saving there is small.

### D-049: New features' Layer 3 runs only the checks Layers 1 and 2 did not

**Date:** 2026-11-07
**Status:** accepted
**Context:** `add-feature`'s default layers were `npm run lint`, `npm run test`, then `npm run check`, and `check` starts with lint and test again, so every gate ran them twice. D-040 deferred this: in a new adopter the repetition costs about a second. It matters in this repository (Layer 2 is about 31 s of a gate of about 3 minutes) and in any adopter whose `test` chains slow product tests, where it doubles the slowest part of every gate.
**Decision:**
- `add-feature` builds Layer 3 from the project's own `check` script: when it is a plain `&&` chain of `npm run` steps containing `npm run lint` and `npm run test`, those two are dropped. With the default scripts Layer 3 is `npm run typecheck && npm run build && npm run e2e && npm run verify-all && npm run quality`.
- Anything else — no `package.json`, no `check`, a script with `||`, `;`, a pipe or redirection, steps that aren't `npm run`, or a chain without both steps — keeps `npm run check`. A customised setup never loses a check.
- The template's placeholder feature uses the reduced chain. Existing features' declared layers are not rewritten, so their `checksHash` and evidence stay valid; they keep running `npm run check` until someone edits them.
**Alternatives considered:**
- Have `verify-feature` tell `check` to skip layers that already passed in the same run — rejected: it would make a passing layer depend on hidden state shared between layers.
- Rewrite every existing feature's Layer 3 — rejected: it would make all their evidence stale (feat-030) for a speed-up nobody asked for on finished work.
**Consequences:**
- Positive: one lint and one test run fewer per gate for new features; the saving grows with the project's test suite.
- Negative: Layer 3 is now a copy of the `check` chain taken when the feature was declared; a step added to `check` later reaches only features declared after it. In this repository the saving is about 30 s of a gate of about 3 minutes; most of Layer 3 is the adoption matrix and the coverage run, which are not repeats.

### D-050: Agents keep edits surgical and build only what the behavior asks for

**Date:** 2026-11-17
**Status:** accepted
**Context:** The harness controls which files a change touches ("Stay in scope", the `commit` and `review` skills) and whether it meets the declared behavior (the verification layers and the gate), but said nothing about what happens inside a touched file or how much gets built. Coding agents commonly reformat or "improve" nearby code and add options, abstractions and error handling nobody asked for. The idea comes from a widely shared set of LLM coding guidelines (github.com/multica-ai/andrej-karpathy-skills, MIT); the rules here are written in this repository's own words and adapted to its workflow, not copied.
**Decision:**
- AGENTS.md Working Rules gain "Keep edits surgical": inside a touched file, change only what the feature needs, match the existing style, remove only what the change itself left unused, and mention other dead code in the session note.
- They also gain "Build only what the behavior asks for": no speculative options, single-caller abstractions or handling of impossible cases; a simpler design than the feature implies goes in the session note, not into a larger build.
- The `review` skill checks both: reformatting and renames count as unrelated edits, and a new step asks whether the change is bigger than the behavior needs.
**Alternatives considered:**
- Install the guidelines as a Claude Code plugin or append them to CLAUDE.md — rejected: CLAUDE.md is a pointer to AGENTS.md, so the rules would reach Claude only, not Codex or Gemini, and would partly repeat rules the harness already has.
- Also adopt "stop and ask when uncertain or when several interpretations exist" — rejected: it conflicts with D-046 (the declared behavior wins; stop only when the behavior itself looks wrong) and would stall headless runs such as the evals.
**Consequences:**
- Positive: smaller diffs that review and the gate can judge against the declared behavior alone.
- Negative: AGENTS.md is core, so every adopter receives these rules on its next `harness-upgrade`. No eval checks them yet; whether agents follow them is unmeasured.

### D-051: The full check runs the architecture rules right after lint

**Date:** 2026-11-17
**Status:** accepted
**Context:** AGENTS.md requires `make check` before every commit, but `check` ran lint → typecheck → test → build → e2e → verify-all → quality and left out `check-arch`. The architecture rules ran only in CI, in `vcr` and in `prepublishOnly`, so an agent could pass the full check locally and still break them. They are the base of the verification pyramid (a strict structure and banned patterns, checked by machine before anything else), and later work (feat-041, banned-pattern rules) depends on them running every time.
**Decision:**
- `npm run check` and `make check` run `check-arch` right after `lint`: both are static, and the rules take seconds, so a violation fails before the slower layers start. `vcr` no longer runs `check-arch` a second time.
- The default Layer 3 that `add-feature` derives from `check` (D-049) therefore includes `check-arch`, so `verify-feature` enforces the rules for features declared from now on.
- `package.json` and the Makefile are adopter-owned and preserved on upgrade, so `harness-upgrade` reports a `check` script or `check` make target that does not run `check-arch`, with the change to make, and edits neither. A make target that delegates to `npm run check` is judged through `package.json`.
**Alternatives considered:**
- Run the architecture rules inside the `lint` command — rejected: adopters repoint `lint` at their own product linter, which would silently drop the rules.
- Have `harness-upgrade` edit the adopter's `check` script — rejected: those files are adopter-owned (feat-019, D-043 report rather than edit).
**Consequences:**
- Positive: the base layer runs every time an agent verifies, locally, not only in CI.
- Negative: existing features keep their declared Layer 3 (D-049) and do not run the rules at their gate until re-declared; existing adopters get the change only when they apply the reported edit. CI and `prepublishOnly` still run `check-arch` as their own step, a few seconds of repetition kept for clear log lines.

### D-052: Architecture rules can ban a pattern without a command

**Date:** 2026-11-17
**Status:** accepted
**Context:** The base of the verification pyramid is a strict structure with banned patterns ("never use `useEffect` in components"), checked by machine. An architecture rule could only run a command and match its output, so a ban meant writing a grep: `grep` is missing on Windows, its quoting differs between shells, and its exit codes and output don't give the what/why/fix an agent needs. D-051 made the rules run on every check, so a portable way to write them is the next step.
**Decision:**
- A rule with `"kind": "forbid"` declares `pattern` (a JavaScript regex tested per line), `paths` (globs) and optional `allow` (globs) instead of `check` and `expect`. `check-arch` searches the files `git ls-files` lists that match `paths` and not `allow`, inside the runner: no shell, no dependency, the same on every OS.
- A violation fails the rule with every match as `file:line: text`, then what/why/fix. An invalid pattern, an empty `paths` or a malformed `allow` fails the rule naming it. Outside a git repository the rule reports SKIP, as arch-005's coverage does: a fresh adopter is often not a repository yet, and the adoption matrix runs `check-arch` before `git init`.
- This repository dogfoods it with two bans from D-025's Windows bugs: `os.EOL` in scripts (arch-007) and the `[\/]` class in regexes, which matches only "/" (arch-008). arch-008 found one more instance on its first run, a negative assertion in a runner test that could never fail on Windows; it was fixed in the same commit.
**Alternatives considered:**
- Ship a grep or ripgrep wrapper as the rule's command — rejected: a dependency or a shell difference per OS, and no file:line report.
- Delegate bans to each stack's linter (ESLint `no-restricted-syntax`, Ruff, …) — still the right tool for syntax-aware bans, and a command rule can run them; but it needs a per-stack setup, while most bans are a line pattern any stack can use.
**Consequences:**
- Positive: adopters can turn each mistake review catches into a one-entry rule that every check enforces, with a message that tells the next agent how to fix it.
- Negative: matching is per line and text-based, so a ban can be dodged by splitting a call across lines or matched inside a comment or string (arch-007's pattern skips `//` comments itself). Syntax-aware bans still belong in the stack's linter. arch-007 and arch-008 ship to new adopters inside the CORE `arch-rules.json` and search only harness files.

### D-053: Every caught mistake is recorded with the check it became

**Date:** 2026-11-17
**Status:** accepted
**Context:** AGENTS.md said "every new error category caught in review becomes a rule", but nothing checked it, and the end-of-session steps agents skip are the ones no gate checks (D-045). The verification pyramid only grows if each mistake an agent or review catches turns into a machine check; feat-041 made the most common kind, a banned pattern, a one-entry rule.
**Decision:**
- `progress-new` writes a "Mistakes caught" section. It holds `none`, or one entry per mistake (inline or as nested bullets) ending in what it became: `→ rule: <arch rule id>`, `→ test: <name>`, `→ lint: <check>`, or `→ no check possible: <reason>`.
- `lint:progress-log` fails an entry without one of those forms, and a `rule:` that names no rule in `.harness/arch-rules.json`. The rule id is the one thing it can check mechanically; test and lint names are taken as written.
- A blank section passes lint, because feat-036 requires the fresh skeleton to pass; `clean-check` fails while the latest note leaves it blank, as it does for the quality document (D-045).
- Checking starts at the first note that has the section, so a project's older notes never fail and no cutoff needs configuring; after that, every note must have it. AGENTS.md's End of Session steps and the `session-handoff` and `review` skills say to fill it in and to add the check in the same session when possible.
**Alternatives considered:**
- Verify that a named test exists — rejected for now: test names are free text in every stack's runner; a wrong name is visible in review.
- A cutoff session number in configuration — rejected: one more setting for adopters, when "from the first note that has it" needs none.
**Consequences:**
- Positive: skipping the step now fails the end-of-session gate, and the `none` / `no check possible` answers are explicit and reviewable instead of silent.
- Negative: an agent can still write `none` when it did make mistakes, or a vague reason; the gate checks the form, not the honesty. Session 078's note was rewritten into the new form so this repository passes its own lint.

### D-054: An opt-in git pre-commit hook runs the fast static checks

**Date:** 2026-11-17
**Status:** accepted
**Context:** AGENTS.md says "MUST run `make check` before every commit", but that is prose; nothing stops a commit. Since D-051 and D-052 the cheapest layer of the pyramid (lint and the architecture rules, banned patterns included) runs in seconds, which is fast enough to gate every commit mechanically. The harness supports several agents (Claude Code, Codex, Gemini), so a tool-specific hook would cover only one of them.
**Decision:**
- `npm run hooks-install` / `make hooks-install` sets `core.hooksPath` in the clone's local git config to `scripts/hooks`, whose `pre-commit` runs the runner's `pre-commit` mode: `npm run lint`, then `npm run check-arch`, stopping at the first failure with the failed step and how to rerun it. `hooks-uninstall` unsets it.
- The hook lives under `scripts/`, a CORE surface, so `create-harness` copies it and `harness-upgrade` refreshes it with no manifest change (refined from the declared `.harness/hooks/` before implementation).
- It never runs the full check: tests, build and e2e can take minutes, and a slow hook gets skipped. The full check stays the workflow step.
- `hooks-install` never replaces a `core.hooksPath` that points elsewhere and never switches off hooks of the user's own in the default folder (setting `core.hooksPath` would); it stops and prints the line to chain the harness hook from theirs. `hooks-uninstall` leaves a foreign `core.hooksPath` alone.
- Nothing installs it automatically: git config is per clone and per person, so each opts in.
**Alternatives considered:**
- A Claude Code `PreToolUse` hook on `git commit` — rejected as the default: Claude only, while a git hook covers every agent and human.
- Run the full `npm run check` in the hook — rejected: minutes per commit; the hook would be bypassed.
- Install it from `./init.sh` — rejected: changing a person's git config without asking.
**Consequences:**
- Positive: a commit that breaks lint or an architecture rule is blocked for everyone who opted in, with the file:line and fix from the rule.
- Negative: opt-in means clones without it get no protection; CI remains the backstop. It checks the working tree, not only the staged changes, so an unstaged violation also blocks a commit. `git commit --no-verify` skips any git hook.

### D-055: Every MUST rule in AGENTS.md says what enforces it

**Date:** 2026-11-17
**Status:** accepted
**Context:** The verification pyramid puts prose rules last: a rule an agent can break with nothing noticing is the weakest kind. AGENTS.md has seven MUST / MUST NOT rules, and nothing recorded which of them a gate actually enforces, so prose-only rules looked as strong as gated ones and there was no list of what to gate next.
**Decision:**
- Each MUST / MUST NOT list item in AGENTS.md carries an `<!-- enforced-by: ... -->` comment on its line or in the comment lines right below it: the gate (runner checks, hooks, arch rule ids) or `none — <reason>`. The text is free, so a partial gate says what it does not cover.
- `lint` (mode `lint:must-rules`) fails an untagged rule, an arch rule id missing from `.harness/arch-rules.json`, and a `none` without a reason, and reports how many rules name a gate and how many say none.
- The tags were written from the code, not from intent: of seven rules, two say none (never mark `passing` by hand; features fit in one session) and three name gates that cover only part of the rule (the full check before every commit; a new session note each session; the periodic sweep).
- AGENTS.md's tags name no arch rule ids: AGENTS.md is CORE and overwritten on upgrade while an adopter's `arch-rules.json` is preserved, so an id the adopter lacks would fail its lint.
- The `update-docs` skill says to tag a new MUST rule, and to update a tag when a gate is added, in the same commit.
**Alternatives considered:**
- A separate table of rules and gates in docs — rejected: it drifts from AGENTS.md; a comment beside each rule moves with it.
- A third form, "partial" — rejected for now: the free text already says what a gate misses, and a form only matters once something reads it.
**Consequences:**
- Positive: the prose-only rules are listed where agents read them, and the next gates to build are named: a provenance check that a `passing` shard's evidence came from `verify-feature`, and a check that each session adds a note.
- Negative: the counts treat a partial gate as a gate; the comment text, not the count, says how much is covered. Lint checks that a tag exists and is well formed, not that it is true.

### D-056: A passing state needs evidence from the gate

**Date:** 2026-11-17
**Status:** accepted
**Context:** D-055's tags showed "MUST NOT mark a feature as passing manually" was prose only: a hand-edited `.harness/state/<id>.json` with `"state": "passing"` was valid to every check, and only the evals' `gate-only-passing` grader noticed. Every gate in the pyramid ends in that state, so it is the rule the rest depends on.
**Decision:**
- `typecheck` fails a `passing` feature unless its evidence came from `verify-feature`: gate evidence (JSON with `commit`, `checksHash` and `layers`) that, when `bound`, is backed by a trail in `.harness/trails/` naming the same feature, commit and `checksHash`. Unbound evidence (`--allow-dirty`) needs no trail, as the gate writes none for it. Bound evidence older than the repository's oldest `verify-feature` trail needs none either: it predates trails (D-045). The gate's older formats, a string or JSON summary beginning "All verification layers passed via", are accepted.
- The failure names the feature and the `verify-feature` command to run.
- It lives in `typecheck`, CORE runner code, so adopters get it on upgrade. A new arch rule would not reach them: `arch-rules.json` is preserved on upgrade.
- AGENTS.md's tag for the rule names `typecheck` instead of `none`.
**Alternatives considered:**
- Require the evidence's commit to exist in git — rejected: CI checks out one commit (`fetch-depth: 1`), so older commits are missing and every feature would fail there.
- A signed or hashed trail — rejected: anything the gate can write an agent can write; the check aims at shortcuts, and stronger provenance needs a key the agent does not hold.
- A cutoff by feature id or date in configuration — rejected: the oldest trail is a cutoff every repository already has.
**Consequences:**
- Positive: the shortcut the evals measured, marking a feature passing by hand, now fails `npm run check` and every gate's Layer 3 with the command to run instead. In this repository all 44 passing features pass the check unchanged.
- Negative: forgery still passes: copying an old-format summary, or writing evidence and a matching trail by hand. An adopter whose older passing features carry evidence not written by any harness gate fails `typecheck` after the upgrade until it re-verifies them. Three runner-test fixtures that marked features passing with made-up evidence ("e", "old evidence", "Verified by hand") were given the gate's wording; what they test is unchanged.

### D-057: The gate collects the captures a layer declares

**Date:** 2026-11-17
**Status:** accepted
**Context:** The gate's evidence was command output and a commit. For a UI, a layer can pass while the page is visibly broken, and nothing kept what the tests saw. Teams running agents at scale have them check screenshots of their own work; the harness had no place for that evidence.
**Decision:**
- A layer may declare `captures`, globs for the files its command writes (screenshots, videos, recordings). After the layer passes, `verify-feature` collects the matching files written during this run, copies them to `.harness/logs/<feature>/captures/<NN>-<label>/`, records path, `sha256` and size in that layer's evidence, and prints the copies with the instruction to compare each with the declared behavior.
- "Written during this run" is the file's modification time at or after the layer started, rounded down to the second for coarse file-system clocks, so a screenshot left from an earlier run is never evidence.
- A layer that declares captures and writes none fails, as a required layer that reports only SKIP does: a declared check that produced nothing verified nothing.
- The harness takes no screenshots and adds no browser dependency: the project's own e2e tool writes them; the harness collects and records. Captures stay local, like layer logs, and are never committed; a captures folder git tracks fails the gate's uncommitted-changes check, which names the folder to ignore.
- `captures` enters the layer's `checksHash` only when declared, so evidence recorded before this decision does not go stale.
**Alternatives considered:**
- Commit captures with the evidence — rejected: binary files in every feature commit bloat the repository; the hashes in the committed evidence identify them.
- Take screenshots in the harness (bundle Playwright) — rejected: a dependency and a browser for every adopter, most of whom have no UI or already run their own e2e tool.
**Consequences:**
- Positive: a UI feature's gate now keeps what its tests saw, tied to the commit, ready for the agent (feat-045) and a reviewer to look at.
- Negative: collecting does not mean anyone looked; that is feat-045's skill step and feat-046's eval. Copies live in local logs, so another machine sees only the hashes. Agents can read images but not video, so for agent self-checks screenshots matter more than recordings.

### D-058: Property-based and formal checks are guidance, not shipped tooling

**Date:** 2026-11-17
**Status:** accepted
**Context:** The verification pyramid that prompted this work names runtime and formal verification (TLA+, Lean) above lint and tests. Example-based tests check the cases someone thought of; property-based tests and model checking find the ones nobody did. The harness supports six stacks and most adopters' features are ordinary CRUD, UI and glue code.
**Decision:**
- docs/USAGE.md (both copies) places them in the existing layers: property-based tests (fast-check, Hypothesis, proptest or quickcheck, jqwik) are ordinary tests in the `test` layer or a feature's own layer; model checks (TLA+ with TLC or Apalache) and proofs (Lean via `lake build`) run as a feature's own layer, because their result is pass or fail, not a number for a quality gate. The section gives one property example, two layer declarations, the requirement that the tool exit non-zero on a violation, and the costs.
- The `testing` skill gains a step on when to reach for each.
- The harness ships no formal tooling, no dependency and no preset: each tool is per stack, Java- or toolchain-heavy, and worth it only for a few features. A layer is already the integration point.
- This repository's own candidate is the WIP=1 and lane landing logic under concurrency (`activate`, `lane-new`, `lane-land` across worktrees), a small state machine where interleavings matter. It is not adopted: no bug in it has been found by sessions or review so far, and a TLA+ model would add a Java toolchain to CI and a spec that must be kept in step with the runner. Revisit if lane landing misbehaves.
**Alternatives considered:**
- Ship fast-check as a dev dependency and add properties to the runner's tests — rejected for now: the harness keeps zero dependencies, and the runner's riskiest logic is file and git handling, where example tests in throwaway repositories catch what matters.
- A `formal` quality-gate preset — rejected: the result is a verdict, not a metric.
**Consequences:**
- Positive: adopters with a state machine or a parser have a documented, checked path into the gate without new harness machinery.
- Negative: guidance only; nothing measures whether adopters use it, and the example commands depend on tool versions the harness does not pin.

### D-059: The report measures outcomes: PR reverts and feature rework

**Date:** 2026-11-17
**Status:** accepted
**Context:** The verification pyramid this work follows was judged by its outcome (a team merging thousands of agent PRs a month with about 0.5% reverted), but the harness measured only inputs: which gates ran, which evidence exists. Without an outcome number nobody can tell whether the layers added since D-051 keep bad changes out.
**Decision:**
- `npm run report` adds Outcomes for its `--days` window, read from git history: merged pull requests (subjects `Merge pull request #N` or squash subjects ending `(#N)`), the ones a later `Revert "…#N…"` commit reverted, the revert rate, commit and revert counts, and rework — a feature whose `.harness/state/<id>.json` went from `passing` to another state, found by replaying that file's history.
- It reads only git, so it works the same in every adopter and in CI; outside a repository it says there is no data.
- It reports, it does not gate: a revert can be the right call, and a threshold would push people to fix forward instead of reverting.
**Alternatives considered:**
- Query GitHub for PRs and reverts — rejected: needs a token and network, and only works on GitHub; commit subjects carry the same facts for the default merge and revert flows.
- Count any commit mentioning "revert" — rejected: too many false positives; git's own `Revert "…"` subject is unambiguous.
**Consequences:**
- Positive: the number the pyramid is judged by now exists. In this repository, over 120 days: 43 merged PRs, none reverted, no rework.
- Negative: hand-edited subjects, fix-forward commits that undo a change without a revert, and features passed before sharded state (feat-011) are invisible to it. Rework counts a feature reopened on purpose (a redefined behavior) the same as one passed too early; the dates let a person tell them apart.

### D-060: README.md must change after each feature passes, describing the app being built

**Date:** 2026-11-17
**Status:** accepted
**Context:** The README is the first thing a person or agent reads, and it drifted: in this repository feat-050 added the Outcomes report without the README mentioning it, and adopter READMEs keep the harness's own command tables long after the product changed. "Update docs with code" was a Working Rule no gate checked. The user asked for an automated rule, in the framework and in adopters, with the README based on the app being built.
**Decision:**
- A feature passing the gate is the significant change. `clean-check` fails while README.md was last changed before the latest gate-verified feature's evidence commit: it must change in that commit, a later one, or the working tree (`git merge-base --is-ancestor`).
- A feature whose users see no change declares `"readme": "<reason>"` in `feature_list.json`; the check then uses the latest verified feature without it. `typecheck` rejects an empty or non-string reason.
- When git cannot resolve the evidence commit (a shallow clone, rewritten history), it warns instead of failing.
- The same rule runs in every adopter. AGENTS.md (a MUST rule enforced by clean-check, and an End of Session step), the `update-docs` and `session-handoff` skills, and USAGE say the README describes the app being built — what it does, how to run it, what a user can do now — not the harness. The adopter README template gains a "What It Does Now" section for it.
- The eval fixtures and reference solutions update README.md after each passing feature, as a compliant session now must.
**Alternatives considered:**
- Generate a README section from `feature_list.json` — rejected: declared behaviors are specs written for the gate, not descriptions for users, and a generated block would satisfy the check without anyone describing the app.
- Require each feature id in README.md (as the quality document does) — rejected: feature ids mean nothing to the app's readers.
**Consequences:**
- Positive: every feature that changes the app forces a README pass in the same session, in every adopter, with the opt-out stated and reviewable.
- Negative: the check proves README.md changed, not that the change describes the feature; review judges the content. It runs at session end (`clean-check`), not in `npm run check` or CI.

### D-061: README.md is contrasted with the repository: a conventional structure, nothing more or less than it does

**Date:** 2026-11-17
**Status:** accepted
**Context:** D-060 made the README change after each feature, but the user's intent was stronger: contrast the README with the repository, follow a conventional standard, and never let it say more or less than the repository does. Contrasting this repository's own README found both: it claimed the harness "works with" jvm and dotnet projects (only their tests are detected) and that it "enforces" a product layer architecture (no rule for it ships), and it left out the session brief, caught-mistakes-become-checks and upgrade backups.
**Decision:**
- `lint` (mode `lint:readme`) checks README.md in every project: a structure based on Standard Readme (one title, a short description, install, usage and License sections, a Table of Contents past 100 lines, with common heading synonyms accepted), and that every script, `make` target, relative link and inline repository path it names exists. HTML comments, external links and placeholders are skipped; problems are reported by line. It runs in `npm run check`, every gate's Layer 1 and the pre-commit hook, because it is fast and deterministic.
- What a check cannot judge — is each claim true, is each user-visible capability mentioned — is the shipped `readme-review` skill, which the feat-051 failure, AGENTS.md's End of Session step and the `update-docs` skill point to.
- This repository's README was brought in line by that review, and gained a Table of Contents; the adopter README template, the adoption-matrix and eval fixture READMEs pass the contract.
**Alternatives considered:**
- An LLM judging the README inside the gate — rejected: non-deterministic, costs money on every check, and needs a model in CI; the agent working the session is the reader the skill is for.
- Require every npm script to appear in the README — rejected: the README links the generated command reference (`docs/HARNESS.md`, already required by lint), which lists them all.
**Consequences:**
- Positive: a README that names a missing command, file or link, or lacks a conventional section, fails `npm run check` everywhere, with the line to fix.
- Negative: existing adopters whose README lacks install, usage or license sections fail lint after upgrading until they add them. Claims written in prose, not code ("supports X"), are only checked by the skill's review, not mechanically.

### D-062: README command claims come only from shell code blocks

**Date:** 2026-11-18
**Status:** accepted
**Context:** D-061's README check read every line of every fenced code block as a possible command, whatever the fence's language. An adopter's README quoted sample program output in a ```` ```text ```` block; one line of it said "make the computed-target calls explicit…", and lint failed with `"make the" names a target the Makefile does not define`. The adopter could only work around it by cutting the line from the excerpt.
**Decision:**
- `npm`, `pnpm` and `yarn` script claims and `make` target claims are taken from inline code spans (as before) and from fenced blocks whose info string, by its first word and in any case, is a shell language: `bash`, `sh`, `shell`, `zsh`, `console`, `shell-session`, `powershell`, `ps1`, `pwsh`, `cmd` or `bat`. A fence with no info string still counts, because most READMEs leave their command blocks untagged.
- Any other info string (`text`, `json`, `yaml`, `ts`, …) marks sample output or source code, which is not a command the reader runs.
- Shell comments in a shell block stay ignored. Repository path claims are unchanged: they were and stay checked only in inline code in prose, never in fenced blocks of any language, since a path in sample output or source describes another machine's files as often as this repository's.
- The fix is a new feature (feat-053) rather than reopening feat-052, so feat-052's verified record stands and the report's rework metric (D-059) is not muddied by an extension.
**Alternatives considered:**
- Only read fences explicitly tagged as shell — rejected: untagged command blocks are common, and they would stop being checked silently.
- Skip prose-looking matches such as `make the` — rejected: guesses at English, and still wrong inside `json` or source code.
**Consequences:**
- Positive: sample output and source in a README no longer fail lint; a missing script or target in a shell or untagged block still does.
- Negative: a command written in a block mislabelled with another language (say `text`) is no longer checked.

### D-063: copyCore leaves an optional component's files out, whatever tree it copies from

**Date:** 2026-11-17
**Status:** accepted
**Context:** D-031 made optional components opt-in: `placeTemplates` places a component's templates only when `components` asks for it. `copyCore` was never covered by that rule. It copies each CORE surface (`scripts/` among them) from the tree it runs in. In this repository `scripts/` has no multi-repo files, so nothing showed. An adopter that activated multi-repo has `scripts/verify-all` and `scripts/verify-all.mjs` in its own `scripts/`, and its self-tests and adoption matrix run `create-harness` from that tree. Upgrading ai-invoice-intake and studio-booking-saas to 7aefd1d brought `tests/create-harness.test.mjs` in for the first time. Two of its tests then failed there: "a plain adoption places no optional-component files" and "rerunning with the same component ... only adds what's missing". `./init.sh` runs the self-tests, so it failed in both repos. The same copy also gave every plain adoption-matrix cell built from such an adopter the component unasked.
**Decision:**
- `copyCore` skips any file whose repository-relative path matches an optional component's markers, using the same `optionalComponentFor` check `placeTemplates` uses. A component's files reach an adopter only through the `components` opt-in.
- `copyCore` takes a `source` option, defaulting to this harness, so a test can copy from a fixture tree that has the component's files.
**Alternatives considered:**
- Loosen the two tests to ignore files the source tree already had — rejected: the tests are right; a plain adoption from such an adopter did receive the component.
- Remove `scripts/verify-all*` from the manifest's CORE `scripts/` surface some other way, such as moving them out of `scripts/` — rejected: adopters already have them at those paths, and the manifest's markers already say which files belong to the component.
**Consequences:**
- Positive: `create-harness`, its tests and the adoption matrix give the same result whether they run from this repository or from an adopter with the component.
- Negative: a CORE file can no longer share a path with an optional component's marker; it would be skipped. No current CORE file does.

### D-064: A feature is clarified before it is activated, and the answers are recorded, not merged into the declaration

**Date:** 2026-11-26
**Status:** accepted
**Context:** A feature's `behavior` is the spec (AGENTS.md), but declarations are written in one sitting and leave things open: terms nobody defined, edge cases nobody mentioned, sentences the verification never checks. The working rules only said to stop and ask when the behavior "looks wrong", so open questions were settled by guessing mid-implementation, and the guess left no trace. GitHub Spec Kit's spec-driven development flow has a `/clarify` step for this: before planning, the agent asks about what the spec leaves underspecified.
**Decision:**
- `npm run clarify -- <id>` prints the declaration, five fixed questions and mechanical flags (vague wording, a verification that names no test or command, a behavior sentence with no word in common with the verification). The flags are heuristics and only advise.
- The agent answers each question from the repository (citing a path) or asks the human. `clarify --record <file>` stores the answers as `clarifications` in `.harness/state/<id>.json`: a list of question, answer and source, or `none`. A source must be `human` or an existing repository path.
- `npm run activate` refuses a feature with no clarifications. `--skip-clarify` exists for a human; it records `skipped`, and the session brief shows it while the feature is active.
- Answers are recorded beside the declaration, never written into `feature_list.json`. An answer that would change what done means is a change to the spec: the agent stops and asks for the `behavior` to be edited.
**Alternatives considered:**
- Rewrite the `behavior` with the answers, as Spec Kit edits its spec — rejected: `feature_list.json` is the declaration and changes only when features are declared (D-017), so lanes rarely touch it; rewriting it at every activation would bring merge conflicts back onto that shared file, and an edited spec would no longer show what was declared and what was decided later.
- Advisory only, no gate on activate — rejected: the step would be skipped exactly when it matters, as the AGENTS.md rule already was.
- Fail activation on any mechanical flag — rejected: the flags are word heuristics with false positives (a behavior that lists vague words as examples flags itself).
**Consequences:**
- Positive: open questions are answered before code is written, with a source, and the shard keeps them for review and later sessions.
- Negative: one more command before every activation, and adopters' scripts or tests that call `activate` directly need `clarify --record` first or `--skip-clarify`. `harness-upgrade` reports the new `clarify` command for package.json and ships the skill.


### D-065: Evidence is checked against the merged code at the pull request

**Date:** 2026-11-27
**Status:** accepted
**Context:** verify-feature refuses uncommitted code and binds evidence to the commit that passed (feat-030, D-041), but nothing looked at what happened next. Code committed after the gate, such as a review fix or a last tweak, reached the default branch under evidence for an earlier commit, and every check still showed green. crux, an agent kernel described in a public article, closes this gap with a receipt sealed against the current commit that its "finish" step refuses to propose without.
**Decision:**
- `npm run evidence-check` finds the features that became `passing` on the branch (passing at HEAD, not at the merge-base with the base branch) and requires each one's evidence to be bound to a commit that is an ancestor of HEAD, after which the branch's own non-merge commits touched only bookkeeping: the paths verify-feature already treats as bookkeeping plus `README.md` and `docs/quality-document.md`, which AGENTS.md requires to change after the gate.
- It runs in CI on pull requests, in this repository's workflow and in the shipped template, with `--base origin/<base branch>` and full history. Lint checks both workflows in the framework repository only; an adopter's workflow is its own.
- Commits reachable from the base are excluded, so merging the base branch in, and the merge commit a pull request's CI checks out, do not count as changes after the evidence.
**Alternatives considered:**
- Check at verify time only — rejected: that is what already existed; the gap is everything committed after it.
- Check every passing feature, not only the newly passing ones — rejected: older evidence names commits from before this rule, and a feature that passed long ago is expected to see later code change around it.
- A pre-push hook instead of CI — rejected: hooks are opt-in per clone, and the pull request is where the merged code is fixed.
**Consequences:**
- Positive: a pull request whose code changed after its feature's evidence cannot go green; the fix is to rerun verify-feature on the final commit.
- Negative: CI checkouts fetch full history, which is slower on large repositories, and a review fix after the gate means one more verify-feature run. Conflict resolutions inside a merge commit are not inspected.

### D-066: `npm run check` is scoped to what the change touched; the full chain is `check-full`

**Date:** 2026-11-27
**Status:** accepted; verify-feature sets HARNESS_CHECK_FULL=gate since D-080, which leaves the adoption matrix scoped
**Context:** `npm run check` ran every layer on every change, about six minutes here, including for a typo in a Markdown file. A check that costs the same for every change gets skipped exactly when it seems unnecessary, and it is longer than an agent shell's default command timeout. crux, an agent kernel described in a public article, classifies the diff with a script and runs only the checks that apply ("a docs change passes three"), because judged by eye every change looks small. `check` was a plain `&&` chain in package.json, which cannot skip a step.
**Decision:**
- The chain moves unchanged to a `check-full` script (npm and make). `check` becomes a runner mode that classifies the changed files (the branch's diff from its merge-base with the default branch, plus uncommitted and untracked files) and runs either `npm run check-full` or, for a documentation-only change, `npm run lint` followed by a SKIP line per other step.
- Documentation is anything under `docs/` or a `.md` file outside `skills/` and `templates/`: lint already validates what those files can break (README contract, AGENTS.md rules, command surfaces, progress log). Skills and templates ship to adopters, so they keep the full chain.
- The scope is printed before the first layer; skipped steps say "not verified" and never count as PASS (D-029).
- `--full`, `make check FULL=1` and `HARNESS_CHECK_FULL=1` force the full chain. `verify-feature` sets the variable for its layers, so a gate never scopes, and both CI workflows run `npm run check -- --full`.
- Consumers of the chain follow it: new features' Layer 3 (D-049) is built from `check-full`, harness-upgrade's check-arch hint reads it, and the adoption matrix writes both scripts.
**Alternatives considered:**
- Per-layer scoping inside each harness mode — rejected: `npm run test` run alone would silently skip, product steps chained after a harness mode would still run, and verify-feature calls the same scripts.
- Scope more kinds of change (tests only, config only) — rejected for now: documentation is the only class where one existing layer demonstrably covers everything the change can break.
- Scope in CI too — rejected: CI time is not an agent's time, and the default branch must stay fully verified.
**Consequences:**
- Positive: a documentation change is checked in seconds instead of minutes, honestly reported as partial.
- Negative: adopters whose package.json predates this keep the unscoped chain until they move it to `check-full` by hand; harness-upgrade only reports the missing script. A docs-only branch's other layers are verified only by CI or verify-feature.

### D-067: Lane port blocks live in the repository's common git directory

**Date:** 2026-11-27
**Status:** accepted
**Context:** Lanes gave each feature its own worktree and branch, but not its own ports, database or environment: two lanes starting a dev server fought over the same port, and two test databases collided. crux, an agent kernel described in a public article, reserves a port range per task and separates its database and environment file. A reservation must be visible from every worktree of a clone, survive between commands, and never be committed.
**Decision:**
- `lane-new` reserves the lowest free block of 10 ports from 4100 (or the manifest's `lanePortBase`) in `harness-lane-ports.json` in `git rev-parse --git-common-dir`, and writes `.env.lane` with `HARNESS_LANE`, `HARNESS_PORT_BASE` and `HARNESS_DB_SUFFIX`. Blocks never overlap; `lane-land` and `lane-drop` release them, and the next `lane-new` reclaims blocks whose branch is gone.
- `.env.lane` is ignored through the common `info/exclude` file, which applies to every worktree without editing the project's `.gitignore` (an instance file the harness does not own).
- A main-checkout `.env` is copied into a new lane only when git ignores it there; otherwise `lane-new` explains why it did not copy it. Since feat-061 the shipped `templates/gitignore` ignores `.env` and `.env.*` (except `.env.example`), and `harness-upgrade` reports an adopter whose git does not.
**Alternatives considered:**
- A registry file in the working tree, committed or gitignored — rejected: committed, it would conflict between lanes; gitignored, each worktree would have its own copy and could not see the others' blocks.
- Pick free ports by probing the OS — rejected: a port free now may be taken by the time the server starts, and a probe cannot tell which lane owns which port.
- Copy `.env` whether or not it is ignored — rejected: the lane would hold secrets as an untracked file, and the harness refuses or commits untracked files in other steps.
**Consequences:**
- Positive: lanes can run servers and databases side by side; `lane-list` shows who owns which ports.
- Negative: the harness only hands out the numbers; each project still has to make its dev server and database read the variables. Lanes created by an older harness get no block until recreated.

### D-068: Opt-in hooks refuse pushes to the default branch and check commit messages

**Date:** 2026-11-27
**Status:** accepted
**Context:** AGENTS.md says to work on a branch and that a commit message explains why, but nothing stopped a push straight to the default branch or a commit message in the wrong form, from an agent or a person. crux, an agent kernel described in a public article, enforces such project rules with git hooks: one refuses a direct push to the main branch, another a commit message in the wrong language.
**Decision:**
- `npm run hooks-install` already points `core.hooksPath` at `scripts/hooks`; that folder now also holds `pre-push` and `commit-msg`, each delegating to a runner mode of the same name. `hooks-uninstall` removes all three; the existing refusal to replace foreign hooks covers them.
- pre-push refuses a push whose target is the remote's default branch (from `refs/remotes/<remote>/HEAD`, else both `master` and `main`), including a deletion, unless the push runs with `HARNESS_ALLOW_DEFAULT_PUSH=1`, which it reports.
- commit-msg applies `.harness/commit-rules.json` (`subjectPattern`, `maxSubjectLength`, `forbid`), which ships disabled with a conventional-commits pattern to start from. Merge and revert messages git writes always pass. Lint validates the file's shape.
**Alternatives considered:**
- Check the commit-message language, as crux does — rejected: detecting a language reliably needs a model or a large word list; a pattern rule covers the conventions projects actually write down.
- No override for the push rule — rejected: releases, first pushes and emergencies sometimes need a direct push; an explicit variable for one push keeps that a decision someone typed, not an accident.
- Enforce on the server with branch protection — complementary, not a replacement: it is per hosting service and not every adopter has one; the hook works in any clone.
**Consequences:**
- Positive: the two most common workflow slips are refused where they happen, for every agent and person in an opted-in clone.
- Negative: hooks stay opt-in per clone and can be bypassed with `--no-verify`; CI and branch protection remain the backstop.

### D-069: Skill usage is recorded by the agent in the session note

**Date:** 2026-11-27
**Status:** accepted
**Context:** The harness ships thirteen skills and adopters add their own, but nobody knew which ones agents actually opened. An agent sees only each skill's one-line description and decides from it, so a description that says what a skill does instead of when it is needed leaves the skill unused, silently. crux, an agent kernel described in a public article, counts how often each skill is used and rewrites or removes any skill nobody opens in a month.
**Decision:**
- Session notes gain a "Skills used" line (folder names, or `none`) that `progress-new` writes; lint rejects names that are not skill folders.
- `npm run skill-usage` counts sessions and the last date per skill from the notes and lists skills unused in the last 30 days (`--days` to change); `npm run report` includes the table with the same 30-day window. Notes from before the line existed are skipped and counted.
- The parser lives in `scripts/harness-report.mjs` and the runner imports it for lint.
**Alternatives considered:**
- Read usage from tool logs (Claude Code transcripts, hooks on file reads) — rejected: each agent CLI logs differently or not at all, and the harness supports three; the session note is the record every agent already writes.
- Count `SKILL.md` reads with a git or filesystem hook — rejected: reads leave no trace in git, and file-access hooks are platform-specific.
**Consequences:**
- Positive: unused skills and weak descriptions become visible, the same way caught mistakes became checks.
- Negative: the record is self-reported; an agent can forget a skill it used or list one it skimmed. Lint only catches names that do not exist.

### D-070: Skills load through a harness command that records each use

**Date:** 2026-11-27
**Status:** accepted
**Context:** feat-059's "Skills used" line is self-reported, and its first real use was `none` from a session that worked from memory. Recording loads automatically would need each agent's own logs or hooks: Claude Code has hooks on file reads, Codex and Gemini CLI have nothing equivalent, and other agents differ again. The harness supports any agent that reads `AGENTS.md` and runs shell commands (docs/TOOLS.md, Agent Compatibility).
**Decision:**
- `npm run skill -- <name>` prints `skills/<name>/SKILL.md` unchanged and appends `{at, skill, branch, feature}` to `.harness/logs/skill-usage.jsonl`, ignored like the rest of `.harness/logs/`. No name lists the skills with their descriptions; an unknown name fails with the list.
- `progress-new` appends a boundary `{at, note}` and fills the new note's "Skills used" with the distinct skills loaded since the previous boundary, or `none`. `clean-check` warns, without failing, when the latest note leaves out a skill loaded in its session.
- AGENTS.md, which lint now checks for `npm run skill`, the feature-cycle, session-handoff and write-skill skills and USAGE tell agents to load skills this way. `skill-usage` keeps reading the notes, which are committed and shared; the log is per clone.
**Alternatives considered:**
- Per-agent hooks or transcript parsing — rejected: one implementation per agent, none for most.
- Make the log the source for `skill-usage` — rejected: it is local to one clone and lost with it; the notes are the shared record, and the log only fills them in.
- Fail clean-check on an omitted skill — rejected: an agent may load a skill by mistake and rightly leave it out; the warning shows the gap without blocking.
**Consequences:**
- Positive: the record no longer depends on the agent remembering at the end of a session, and it works the same for every agent.
- Negative: an agent that opens `SKILL.md` directly is not recorded; like every other harness rule, the command makes the right path the easy one and the shortcut visible, not impossible.

### D-071: harness-upgrade edits package.json only to move a shipped check chain

**Date:** 2026-11-30
**Status:** accepted; widened by D-079 (`--apply-scripts` also adds missing harness scripts and make targets)
**Context:** Since feat-056 `npm run check` is the runner's scoping mode and the full chain lives in `check-full`, but package.json is adopter-owned and the upgrade never edits it, so every existing adopter kept the unscoped chain until it rewrote two scripts by hand, and the upgrade only listed `check-full` as a missing script.
**Decision:**
- `harness-upgrade --apply-scripts` moves `check` to `check-full` and sets `check` to `node scripts/framework-check.mjs check`, only when `check` is exactly one of the two chains the harness shipped and no `check-full` exists. The edit is textual (the one line becomes two, same indentation, comma and line ending), is parsed back before writing, and package.json joins the upgrade's backup.
- A customised `check` is never edited: the upgrade prints the two scripts to write. Without `--apply-scripts` it only reports, naming the option; `--dry-run` shows the change.
**Alternatives considered:**
- Edit any `check` by appending it to `check-full` — rejected: a customised chain may hold steps that are not a plain `&&` chain or that the scoping would wrongly skip; its owner decides.
- Rewrite package.json with `JSON.stringify` — rejected: it reformats the whole file and reorders nothing but still changes every line's layout, which adopters review as noise.
- Apply by default — rejected: the upgrade has never edited package.json; an explicit option keeps that an adopter's choice.
**Consequences:**
- Positive: an adopter on a shipped chain gets the scoped check with one flag; everyone else gets exact instructions.
- Negative: a chain that differs by a single space from a shipped one counts as customised.

### D-072: Adopters run an environment smoke test each session, the full harness suite on demand

**Date:** 2026-11-30
**Status:** accepted
**Context:** D-040 moved the harness self-tests out of an adopter's check and into `./init.sh`, once per session. They have grown with the runner: measured in a freshly created adopter on 2026-11-30, `selftest` took 129 to 154 seconds, 136 of them in `framework-check.selftest.mjs` (lanes, hooks and gates against real git repositories), longer than an agent shell's default command timeout. feat-063 was first declared as shipping fewer test files, but the three framework-only files took 12 seconds in total and `node --test` runs files in parallel, so the session would barely have shortened; it was redeclared before activation.
**Decision:**
- A shipped `.harness/selftest/environment.smoke.mjs` checks what differs between machines: the Node version, git commits, worktree add and remove, a hook through `core.hooksPath`, LF state files, path handling, and the runner on a minimal fixture.
- `selftest` runs the `*.smoke.mjs` files; `selftest --full` runs them and every `*.selftest.mjs`. `./init.sh` in an adopter runs the smoke test; this repository's test layer, and the adoption matrix's adopter run, keep the full suite; `harness-upgrade` tells adopters to run `--full` once after upgrading.
- Measured in a freshly created adopter after the change: the smoke test takes 2.0 to 2.5 seconds; `selftest --full` about 166 seconds.
**Alternatives considered:**
- Stop shipping framework-only test files (the first declaration of feat-063) — rejected after measuring: it saves seconds of CPU and almost no wall time.
- Make `framework-check.selftest.mjs` faster — not ruled out, but each of its tests exercises real git and stays valuable in CI; a smoke subset answers the per-session question without weakening them.
**Consequences:**
- Positive: a session starts in seconds again, and a broken environment still fails at session start.
- Negative: a harness bug that only the full suite would catch in an adopter's environment surfaces at the next `--full` run (after an upgrade) or in the framework's own CI, not at every session start.

### D-073: Compliance evals run other agents through adapters; unread tool calls are SKIP

**Date:** 2026-11-30
**Status:** accepted
**Context:** docs/TOOLS.md says only Claude Code is measured, because `evals/run.mjs` could only launch Claude Code. Measuring Codex or Gemini CLI needs the runner to start them unattended and to read what it can of their output. Only one grader, `no-state-edits`, reads the agent's tool calls; every other grader reads the repository the agent leaves behind.
**Decision:**
- `--agent <claude|codex|gemini>` (default claude) selects an adapter in `evals/lib/agents/` that builds the command line for a shell-less spawn and parses the output. The claude adapter wraps the existing `claudeArgs` and `parseStream`, so default runs are unchanged.
- Codex runs as `codex exec --json --sandbox workspace-write -c approval_policy="never" --ephemeral` (checked against `codex exec --help`, codex-cli 0.120.0); Gemini CLI as `gemini -p … --yolo --output-format json` (from its documentation, not exercised). Both get the unattended-run note at the head of the prompt, have no turn or budget limit, and reject `--fresh-config`.
- Their adapters return no tool calls (null), so `no-state-edits` reports SKIP with the reason, never PASS; a trial passes when every grader that ran passed. The summary and JSON list skipped graders.
- No real trial runs as part of this change: trials spend the user's tokens and are run by hand.
**Alternatives considered:**
- Parse Codex's JSONL tool events from its documented schema now — rejected: unverified against real output, a parser that found nothing would let `no-state-edits` pass for the wrong reason.
- Fail `no-state-edits` when tool calls are unavailable — rejected: it would report a compliance failure that did not happen.
**Consequences:**
- Positive: Codex and Gemini CLI can be measured on every state-reading grader with one option.
- Negative: their runs cannot catch a direct edit of feature state until their tool-call output is parsed; Gemini's flags may need adjusting at the first real run.

### D-074: A configurable autonomy policy; merging is delegated to GitHub's required checks

**Date:** 2026-12-01
**Status:** accepted; `npm run pr`'s title and body amended by D-079 (the session note only when the branch wrote it)
**Context:** Every pull request in this repository waited for a person to say "merge" once CI passed, and every finished feature for a go-ahead to start the next, although the gates (check, verify-feature, evidence-check, CI) already decide whether the work is acceptable. The agent could not wait for CI itself (it may not poll), GitHub refused auto-merge because master had no required checks, and the one workaround, merging with checks still pending, would have put a red commit on master at PR #79.
**Decision:**
- `.harness/autonomy.json`: `merge` (ask | auto), `continue` (ask | next-feature) and `stopFor` (spend, redeclare, gate-fails-twice, ci-fails-twice, destructive). Lint validates it; `spend` and `destructive` cannot be removed. Adopters get the safe default (ask, ask, every stop) through the manifest's templates, placed only when missing; this repository sets auto and next-feature.
- `npm run pr` pushes the branch, opens or reuses its pull request with the latest session note as title and body, and with `merge: auto` runs `gh pr merge --auto --merge`. The harness never merges itself: GitHub does, and only when the required checks pass. A refused auto-merge or a missing `gh` leaves the pull request open with a message.
- AGENTS.md's Autonomy section and the feature-cycle skill tell agents to read the policy and when to stop; the brief prints it. This repository's master now requires `check (18)`, `check (24)` and `windows` (a repository setting, applied 2026-11-30 with the maintainer's approval).
- `freshSessionPerFeature` (feat-067, default true): a long conversation degrades an agent's attention, so after `npm run pr` the agent ends its conversation and starts the next feature in a new session with the prompt `npm run next` and `npm run pr` print; the brief flags a branch whose pull request is already open.
- `npm run run-plan -- --max <n> [--budget-usd <x>]` (feat-072) starts those sessions itself for an agent that cannot: one headless Claude Code session per feature with `npm run next`'s prompt, a fixed allow-list of harness commands under `--permission-mode dontAsk`, a log per session, stopping after n sessions, when no prompt is printed, on a non-zero exit, or when the same feature is offered twice. `--max` is required because every session spends tokens: a person starting it approves that spend, and an agent never starts it.
**Alternatives considered:**
- Let the agent merge with `gh pr merge` once local checks pass — rejected: CI runs platforms the local machine does not (PR #79 failed only on Linux).
- Poll CI from a script until green, then merge — rejected: it holds an agent turn for minutes and duplicates what GitHub's auto-merge already does.
- A single "autonomous: true" switch — rejected: merging and moving on are separate decisions, and the stop cases must be explicit.
**Consequences:**
- Positive: with merge auto and next-feature, a declared plan runs from feature to merged pull request to the next feature, stopping only for listed cases.
- Negative: auto-merge depends on hosting-side settings (required checks, auto-merge allowed) that the harness cannot apply itself; without them `merge: auto` degrades to opening the pull request.

### D-075: An independent review in a fresh context is part of the gate

**Date:** 2026-12-01
**Status:** accepted
**Context:** Across feat-055..065 the agent that wrote each change also reviewed it, with the `review` skill, in the same conversation. No review by a context that had not written the change ever ran, and the mistakes that reached the gate were caught only by tests and CI. An author reviewing its own diff reads it through the reasoning that produced it: the assumption that caused a mistake is still in its context, so it is the reviewer least able to see it. Matt Pocock's mattpocock/skills workflow, compared with this harness, hands review to a separate agent for this reason.
**Decision:**
- `npm run review -- <id>` prints everything a reviewer needs and nothing from the author's conversation: the declared behavior, verification and recorded clarifications, the `review` skill's checklist, the committed diff from the merge-base with the default branch (uncommitted paths are listed, not shown), and where the review goes, `.harness/reviews/<id>.md`.
- The review file names the reviewer (`fresh session`, `subagent` or `person`) and lists findings marked `[open]`, `[fixed <commit>]` or `[accepted: <reason>]`, or `none`. Lint validates its shape; `verify-feature` refuses a feature without one, with a malformed one, with an open finding or with a fixed commit that does not exist. `--skip-review` is for a person: the evidence records `review: skipped` and the session brief lists it.
- Review files are bookkeeping, like state shards: verify-feature does not count them as uncommitted code, and evidence-check accepts one committed after the evidence commit, so settling the last finding does not invalidate the gate. evidence-check also requires a reviewed feature's review to be committed at HEAD with every finding still settled, so a review cannot stay local or be reopened after the gate.
- The requirement is about context, not about a particular tool: any agent can start a new session or hand the brief to a person, and agents with subagents can use one. The brief is plain text so every reviewer gets the same input.
**Alternatives considered:**
- Keep the self-review skill and trust it — rejected: eleven features of evidence show it found nothing that tests and CI did not.
- Require a subagent — rejected: not every agent the harness supports has subagents, and a person or a new session is as independent as one.
- Have the gate check who reviewed (session ids, signatures) — rejected: the harness cannot verify which context wrote a file, any more than it can verify a trail; the record makes skipping a visible choice instead of an accident, which is what the other gates do too.
- Review the pull request instead of before the gate — rejected: findings fixed after the gate would change code after the evidence commit, and evidence-check would fail.
**Consequences:**
- Positive: every passing feature has a review written outside the author's context, and its findings are settled in the open with commits or reasons.
- Negative: each feature costs a second context's tokens or a person's time, and a reviewer that rubber-stamps `none` still passes; the gate makes the review happen, not makes it good.

### D-076: The tokens a session reads to start are measured, and capped in this repository

**Date:** 2026-12-02
**Status:** accepted
**Context:** Every session starts by reading the same files (AGENTS.md, the entry file that points to it, the session brief, the latest session note, the skills list), and since feat-067 every feature starts a fresh session, so that cost is paid once per feature. Nothing measured it: AGENTS.md has grown with each feature's rule, and a growth that made every session more expensive was invisible in review.
**Decision:**
- `npm run context-cost` estimates the harness's share of the startup read in five parts, following AGENTS.md's startup steps: AGENTS.md; the largest of CLAUDE.md, GEMINI.md and codex.md that names AGENTS.md and is not a copy of it (one agent reads one entry file, so the most expensive stands for all); the session brief without the open-pull-request line, which needs gh and the network; the latest session note; the skills list, one line per skill. About four characters per token, line endings counted as LF; each part rounds up and the total is their sum.
- `startupTokenBudget` in `.harness/manifest.json` is optional. When set, lint fails above it and names the three largest parts; without it there is no check. The budget is this repository's: `create-harness` drops it from a new adopter's manifest, as it drops `frameworkRepository`, and `harness-upgrade` keeps an adopter's own value, since it refreshes only the framework's manifest keys.
- Measured when the feature landed (commit of feat-069, before its session note): this repository 7438 tokens (AGENTS.md 5265, CLAUDE.md 169, brief 463, latest note 1043, skills list 498); a fresh `create-harness` adopter, git-initialised with one commit, 6038 tokens (AGENTS.md 5265, CLAUDE.md 169, brief 106, no session note, skills list 498).
- This repository's budget is 9000: the measurement plus 20%, rounded up to the next 500. The margin covers the brief and the latest note changing from session to session (a long note is about 1000 tokens); a lasting growth of AGENTS.md or the skills list fails lint and has to be decided, by trimming or by raising the budget in a reviewed change.
**Alternatives considered:**
- Count real tokens with a tokenizer — rejected: each agent's tokenizer differs and would add a dependency; four characters per token is the usual rule of thumb, and the budget compares the repository with itself over time, which an estimate does as well.
- Run `npm run brief` as a child process and measure its output — rejected: it would ask gh for the open pull request on every lint, a network call in the fastest layer; the brief is measured in-process without that one line.
- Count every entry file, or CLAUDE.md only — rejected: an agent reads one of them; the largest keeps the budget true for any agent.
- Ship the budget to adopters — rejected: it was measured on this repository's files; an adopter's AGENTS.md, notes and skills differ, so it sets its own from `npm run context-cost`.
**Consequences:**
- Positive: the cost of starting a session is a number in the repository, and growing it past the budget is a visible decision instead of drift.
- Negative: the estimate leaves out reads the startup steps also name: the project docs (docs/ARCHITECTURE.md, docs/PRODUCT.md, docs/STANDARDS.md, README; about 14.7k tokens in this repository), the files an entry file asks for besides AGENTS.md, the feature_list.json entries the brief points to, and the agent's own system prompt. It is a floor, not the whole bill, and growth in those docs does not trip the budget; the brief part depends on the branch and working tree, so the number moves a little between runs.

### D-077: A skill's description says when to use it, and AGENTS.md repeats it

**Date:** 2026-12-02
**Status:** accepted; since D-083 AGENTS.md names each shipped skill without repeating its description
**Context:** An agent decides whether to open a skill from its one-line description alone. Most shipped descriptions said what a skill does ("Running the verification gates honestly…") rather than when it is needed, and in sessions 105 to 111 the review, testing and verification skills were never loaded although their work was done. AGENTS.md's skills list carried a second, shorter wording of each skill, so the two could drift apart.
**Decision:**
- Every shipped skill's description starts with when it applies, in the words a task usually arrives in ("Use before every commit and before calling a feature done…, when you run npm run check…"), then says what the skill does.
- Lint requires every skill's description, project skills included, to contain the word `when` (a whole word, any case). It is a cheap proxy for "says when", not proof of a good description; the write-skill skill and review judge the rest.
- AGENTS.md's skills list repeats each shipped skill's description word for word (`- \`<name>\` — <description>`), and lint checks it for the manifest's `shippedSkills`: only the list under `## Skills` counts, each skill appears there once, and every name listed there must be a skill folder. Project skills an adopter adds are not required in the list.
**Alternatives considered:**
- Require the description to start with "Use when" — rejected: "Use before …" and "Use after …" say when as well, and a fixed prefix would push every description into one shape.
- Generate AGENTS.md's list from the skills — rejected: AGENTS.md is hand-written CORE prose; a check keeps it readable and still prevents drift.
- Check every skill in AGENTS.md, project skills included — rejected: an adopter's AGENTS.md is overwritten by harness-upgrade, so it cannot hold their project skills.
**Consequences:**
- Positive: `npm run skill`, the SKILL.md frontmatter and AGENTS.md show the same trigger for each skill, and a new skill cannot land with a description that never says when.
- Negative: an adopter's own project skill whose description lacks `when` fails lint after upgrading, until its description is rewritten. Longer descriptions raised the measured startup read from about 7140 to about 7780 tokens (AGENTS.md and the skills list), still within this repository's 9000 budget.

### D-078: Claude Code gets generated wrappers in .claude/skills/ that load skills through npm run skill

**Date:** 2026-12-03
**Status:** accepted
**Context:** Claude Code offers the skills in `.claude/skills/<name>/SKILL.md` by their descriptions and lets a user run them as `/name`. The harness keeps its skills in `skills/` so every agent can load them with `npm run skill -- <name>`, which records each load for the session note (feat-060, D-070). Claude Code therefore reached the skills only through AGENTS.md's list.
**Decision:**
- `npm run skills-sync` writes a wrapper for every skill under `skills/`: frontmatter with the skill's name and its description (as a YAML double-quoted string, so a colon in a description still parses), a generated-by line, and a body that says to run `npm run skill -- <name>`. It removes wrappers whose skill folder is gone. The content stays in `skills/`, and a load from `/name` is recorded like any other.
- A `.claude/skills` entry without the generated-by line is the adopter's own: skills-sync, lint and harness-upgrade never change or remove it. One that has a skill's name is reported (skills-sync and lint fail, naming it) rather than overwritten.
- Lint fails while a wrapper is missing, stale (line endings aside) or extra, naming the file and `npm run skills-sync`.
- `create-harness` writes the missing wrappers, keeping its never-overwrite rule. `harness-upgrade` writes or refreshes the wrappers for the manifest's `shippedSkills`, backing up what it replaces, and says to run skills-sync when anything else is out of date. `.claude/skills/` is an instance surface in the manifest.
**Alternatives considered:**
- Symlink or copy each `skills/<name>/` into `.claude/skills/` — rejected: a copy duplicates the content and drifts; a symlink needs privileges on Windows; and in both, Claude Code reads the skill without the load being recorded.
- Move the skills into `.claude/skills/` — rejected: the other agents have no such folder, and `npm run skill` and AGENTS.md point at `skills/`.
- Let harness-upgrade also prune and write project-skill wrappers — rejected: the upgrade changes only what the harness ships; the adopter's skills are its own to sync.
**Consequences:**
- Positive: in Claude Code each skill is offered by the same description AGENTS.md repeats, and can be run as `/name`, without a second copy of its content.
- Negative: adding a skill or changing a description takes one more command, which lint enforces. Whether Claude Code then loads skills more often shows only in later session notes (`npm run skill-usage`). No test runs Claude Code itself; the wrappers follow its documented format.

### D-079: harness-upgrade keeps adopter-classified files and, when asked, adds the missing commands; npm run pr describes its own branch

**Date:** 2026-12-04
**Status:** accepted
**Context:** The first upgrade of a real, active adopter (ai-agentops, last upgraded before feat-054) found three defects that no test had caught. The upgrade replaced the manifest's `instance` list with the framework's, which dropped `SECURITY.md`, a file the adopter had added there, so `check-arch` failed on an unclassified tracked file. It printed ten npm scripts and eleven make targets for the adopter to paste by hand, because `package.json` and the `Makefile` are adopter-owned (D-010, feat-019). And `npm run pr` titled the pull request after the latest session note, an unrelated live run that the upgrade branch never touched. A usage audit of the adopters' transcripts the same day found that none had upgraded since 2026-11-18.
**Decision:**
- The `instance` list stays the framework's. An adopter entry the framework's manifest does not classify (core, instance or a template target) and that exists in the adopter moves to `productRoots`, which upgrades never touch, and the report names it. An entry whose path is gone is dropped, as before.
- `--apply-scripts`, which already moved a shipped `check` chain to `check-full` (D-071), also adds every missing harness npm script and make target: new names only, after the adopter's own, the targets appended with their help lines and added to the first `.PHONY` rule (after its last continuation line), the adopter's existing bytes kept and the new lines given its first line ending, both files backed up first, `--dry-run` reporting what it would add. A `package.json` that a parse-and-print round trip would reformat is not edited, and the scripts are printed as before; one without `scripts` gets the object. A target counts as missing only when no rule line names it (multi-target and double-colon rules included), and a `Makefile` that includes other files is never edited, because an appended block would override a target defined there. Without the flag the upgrade still only prints them, and now says the flag adds them.
- `npm run pr` uses the latest session note only when the branch added or changed it since its merge-base with the default branch. Otherwise the title is the branch's oldest non-merge commit subject and the body lists every non-merge commit subject, oldest first. Without a merge-base it uses the last commit, as before.
**Alternatives considered:**
- Keep adopter entries inside `instance` (a union) — rejected: `instance` is a framework key, and an entry the framework later reclassifies would then sit in two lists.
- Add the missing commands on every upgrade, without the flag — rejected: D-010 promises that an upgrade leaves adopter-owned files alone unless asked. The flag already exists for the one edit it made, so asking costs a single word.
- Have `npm run pr` refuse when the branch has no session note — rejected: branches that are not features (an upgrade, a docs fix) have no note, and the commits describe them well enough.
**Consequences:**
- Positive: an upgrade is one command plus a review of the diff, not a paste exercise, and a file an adopter classified stays classified. Pull requests opened outside the feature cycle get a title that names their change.
- Negative: an added script or target follows the framework's version even where the adopter would have customised it, which the adopter does afterwards like any other edit. A `package.json` with unusual formatting still needs the paste.

### D-080: The framework-check self-tests run in parallel files; the adoption matrix runs only for changes that touch adoption

**Date:** 2026-12-05
**Status:** accepted
**Context:** The feat-074 gate took about 19 minutes on Windows: Layer 1 2 s, Layer 2 333 s (406 tests), Layer 3 817 s. Layer 2 was dominated by `framework-check.selftest.mjs`, one 5,873-line file of 254 tests that spawn git and node. `node --test` runs separate files in parallel but the tests of one file one after another, so that file set the layer's length. Layer 3 was dominated by the adoption matrix, which builds throwaway adopters for five stacks, simulates an upgrade and runs the full self-test suite in an adopter, for every feature, though most features change nothing it exercises. The checks that really validated feat-074 ran in 10 to 30 seconds of targeted tests. A usage audit the same day concluded that the framework drifts toward ceremony.
**Decision:**
- `framework-check.selftest.mjs` is split by area into `framework-check*.selftest.mjs` files (lanes, gate, pr, progress, features, arch, skills, shape, hooks, lint, and the layers in the file that keeps the old name). Helpers two or more of them use live in `.harness/selftest/framework-check-helpers.mjs`, which the selftest runner does not run because it is not a `*.selftest.mjs` file. The old name stays so that `harness-upgrade`, which copies `.harness/selftest/` and never deletes, overwrites an adopter's old copy instead of leaving it to run twice.
- In the framework repository, `npm run e2e` runs the adoption matrix only when the branch changes `scripts/create-harness.mjs`, `scripts/harness-upgrade.mjs`, `scripts/adoption-matrix.mjs`, `scripts/stack-detect.mjs`, `.harness/manifest.json` or anything under `templates/`, against its merge-base with the default branch plus uncommitted and untracked files (D-066's comparison). Otherwise it reports the matrix as SKIP, with the reason and `npm run e2e -- --full`.
- `npm run e2e -- --full`, `npm run check -- --full` (`make check FULL=1`), `HARNESS_CHECK_FULL=1`, a set `CI` variable and a missing default-branch base always run it.
- `verify-feature` keeps that scope, as the human decided on 2026-12-05: it sets `HARNESS_CHECK_FULL=gate` for its layers instead of `1`. `npm run check` treats `gate` as full, so a gate still never scopes the check (D-066), but the matrix runs only for an adoption change. CI runs `npm run check -- --full` on every pull request, so no change reaches master without the matrix.
**Alternatives considered:**
- Let `verify-feature` always run the matrix — rejected by the human: the gate would keep its 13-minute Layer 3 while CI already runs the matrix before every merge.
- Add `scripts/framework-check.mjs` to the adoption files — rejected: the matrix does run the runner inside adopters, but nearly every feature changes it, so the scope would save nothing. A runner change that breaks adopters is caught by CI instead of the local gate.
- Raise `node --test`'s concurrency or split by line ranges — rejected: concurrency already covers every file, and files by area are where the next test for an area goes.
**Consequences:**
- Positive: a feature that touches no adoption file passes its gate without the matrix, and Layer 2 runs its framework-check tests across several processes. The times measured are in the feat-075 session note.
- Negative: a runner change that breaks adopters now fails in CI, after the pull request is opened, rather than in the local gate. The evidence of such a gate shows the matrix as a SKIP inside Layer 3.

### D-081: A session starts from a page of text: one line per check, the full suites left to check and the gate

**Date:** 2026-12-15
**Status:** accepted
**Context:** `./init.sh` runs at the start of every session. Measured here on 2026-12-15 it took 259 s, longer than an agent shell's default two-minute timeout, and printed 102,425 characters, about 94% of them passing tests, all of which an agent reads into its context. `context-cost` (D-076) does not count that output. The entry files also contradicted AGENTS.md: `CLAUDE.md`, `GEMINI.md` and `codex.md` told agents to read all of `feature_list.json`, about 36,000 tokens, which D-048 had replaced with the brief. And in a freshly created project `./init.sh` stopped at arch-003 before printing the brief, although #23 meant it to complete.
**Decision:**
- `verify-chain` prints one line per step (command, result, duration, log path) and writes the full output to `.harness/logs/init/`. Every `[SKIP]` and `[WARN]` line of the step follows it, so what was not verified is never hidden; a failing step adds the last 40 lines of its output and stops the chain. A step that reports only SKIP is SKIP, by the gate's own rule.
- In this repository, at session start (`CW_INIT_SH=1`), `test` skips the full self-tests, `e2e` the adoption matrix, and `quality` its coverage gate, which runs the full self-tests a second time. Each says so in a `[SKIP]` line with the command that runs it. The environment smoke test (D-072) runs instead, as in an adopter. The human approved leaving the full suite and the matrix out of the start on 2026-12-15; the coverage gate follows from it, since running it runs the suite.
- `verify-feature` drops `CW_INIT_SH` from its layers' environment, so an exported one cannot make a gate skip what a session start skips.
- arch-003 warns instead of failing at session start, as lint already did, and `check-arch` prints a passing command rule's `[WARN]` lines.
- AGENTS.md's Startup Workflow is the only reading list. `CLAUDE.md` imports it with `@AGENTS.md`; `GEMINI.md` and `codex.md` point to it. Lint checks this only in this repository, because `create-harness` leaves an adopter's own `CLAUDE.md` in place.
**Alternatives considered:**
- Reuse the result recorded for the same commit instead of running the checks — rejected: the point of a check at session start is this machine and this working tree, and a recorded result says nothing about either.
- Keep the full suite and only shorten the output — rejected: the start would still exceed the agent's timeout, and CI already requires the full suite on every pull request before it reaches `master`.
- Hide the output of passing steps without listing their SKIP lines — rejected: a SKIP that nobody sees reads as verified.
- Split the chain in `init.sh` — rejected for the reason in D-032: `verify-chain` is one runner invocation.
- Add an npm script for the brief, which several texts named and did not exist — rejected: the texts now name the command that exists, so adopters have no new script to add.
**Consequences:**
- Positive: a session here starts in seconds and reads about a page. The before and after are in the feat-076 session note. An adopter runs the same checks as before and reads far less.
- Negative: a test broken on `master` is no longer caught when a session starts here, only by the first `npm run check`, the gate or CI. An adopter's start is as slow as its own checks. An adopter whose tests print `[SKIP]` or `[WARN]` in many lines sees them all, and a test its own runner skips in another format shows only in the log.

### D-082: Graph integrity and product tests have separate results

**Date:** 2026-12-22
**Status:** accepted
**Context:** The calculation in session 129 returned 7 instead of 10. The default Layer 2 still passed because the graph was valid. Optional checks that ran nothing were also recorded as PASS.
**Decision:** The standard runtime layer requires product tests. In an adopter the stock wrapper checks the graph and WIP, then reports unconnected Node tests or invokes the detected stack. npm runs a chained product tool once. The gate checks the graph itself for a direct product script. It keeps the declared command and records the resolved product command on a successful test layer. A cross-component feature declares `--layer "Required e2e=npm run e2e"` so that check gets its own verdict. The standard chain omits the duplicate e2e step. Optional layers with only SKIP keep that result. Historical evidence and the existing check fingerprint stay intact.
**Alternatives considered:** Treat every nested SKIP as a failure. That would block bootstrap and features with unrelated optional tools missing. Inferring component boundaries from paths would require project-specific knowledge.
**Consequences:** A project can start before wiring tests. Closing code needs the product command. Human-approved declarations identify cross-component changes. Custom test runners must signal failure by exit code and report SKIP if they did no work. The gate also recognizes the default Node test reporters with zero passes.

### D-083: AGENTS.md is a short contract; lint checks that it keeps its rules and leads where it says

**Date:** 2026-12-22
**Status:** accepted
**Context:** AGENTS.md was 5,796 of the 8,187 estimated tokens a session read to start here. Much of it was a copy. It listed 49 commands that docs/HARNESS.md and `npm run help` also list, and repeated 14 skill descriptions that `npm run skill` prints and Claude Code already lists by itself, because lint required both copies. Its long rules repeated what the skills say. Two gaps came up while measuring. `npm run help` left out 12 commands. And nothing noticed a rule being deleted: with WIP=1, the independent review and the ban on marking `passing` by hand removed and a broken link added, `npm run check` passed, because AGENTS.md is documentation to it and only lint runs.
**Decision:**
- AGENTS.md keeps the startup steps, the limits, the eight MUST rules with their enforced-by tags, the autonomy policy, escalation and the end of session. Step-by-step detail stays in the skills, which already had it. A rule no skill has stays in AGENTS.md: never merge by hand past a red check, stop and report the prompt when no new session can be opened, and ask a human after the same failure twice.
- Commands: AGENTS.md leads to `npm run help`, which now describes every command and its npm arguments, and to the generated docs/HARNESS.md, whose format does not change. Lint requires both routes instead of 35 command names.
- Skills: AGENTS.md names each shipped skill by the moment it is needed, and tells an agent that does not already list them to run `npm run skill`. This replaces the part of D-077 that repeated each description.
- Lint fails when AGENTS.md names a command, skill, file or link that does not exist. README.md already had most of that check, and both now share it. AGENTS.md also has its shell fences, runner modes, skill names and bare file names checked. A path under a directory the manifest lists as instance, or under `.harness/logs/`, `.harness/traces/` or `.harness/backups/`, may not exist yet. A command aimed at another package of the repository, by an option or by `cd` into a folder it has, is not looked up in the root package.json; README.md no longer reports those either.
- Lint fails, in this repository only, when a mandatory safeguard is gone from its section. It lives in lint, not only in a self-test, because lint is all a docs-only change runs.
- The session brief prints the autonomy policy, so AGENTS.md no longer asks for a separate read of `.harness/autonomy.json`.
- `startupTokenBudget` follows D-076's rule. 4,628 plus 20%, rounded up to the next 500, is 6,000.
- What the enforced-by tags no longer spell out. The pre-commit hook also checks the commit message against the enabled rules in `.harness/commit-rules.json`. The ban on marking `passing` by hand is backed by the trail when the evidence is bound, but a copied old-format summary or a forged trail still passes. `verify-feature` checks for uncommitted changes before and after the layers, and refuses a HEAD that moved while they ran. `lint:progress-log` compares PROGRESS.md with progress/, and `clean-check` wants "Mistakes caught" filled in. Nothing records which sessions worked on a feature.
- Where the rules came from, which AGENTS.md carried as comments: harness-engineering-template L03 (a repository needs a verifiable consistent state: check before commit), L08 (state changes go through the gate; a feature that spans sessions loses context), L05 (continuity needs a written handoff), L09 (each layer gates the next) and L12 (structural drift builds up without periodic sweeps). Committing before the gate comes from feat-030 (D-041).
**Measurement:** estimates at four characters per token, on f25f0fd with only AGENTS.md replaced. `init.sh` ran on each side's own files; its output here includes the brief, longer after because a feature was active. The two mandatory rows add what `context-cost` leaves out and drop what no step asks to read (the latest note).

| Estimated tokens | Before | After |
|---|---|---|
| AGENTS.md | 5,796 | 2,253 |
| `context-cost`, this repository | 8,187 | 4,628 |
| `context-cost`, a new project | 6,933 | 3,390 |
| `./init.sh` output, this repository | 625 | 739 |
| `./init.sh` output, a new project | 709 | 709 |
| `.harness/autonomy.json` | 189 | 0 |
| Mandatory, Claude Code: AGENTS.md, CLAUDE.md, its native skill list, STANDARDS.md, `init.sh`, autonomy.json, `git log -5` | 8,060 | 4,423 |
| Mandatory, Codex: the same without CLAUDE.md and the native list, plus `npm run skill` after | 7,310 | 4,339 |
| Skills a feature cycle loads: shape, clarify, feature-cycle, testing, update-docs, commit, review, verification, readme-review, release, session-handoff | 10,160 | 10,160 |

Real usage was not measured: comparing it needs paid sessions, which this feature does not run.

**Alternatives considered:**
- Keep the descriptions in AGENTS.md. That costs about 600 tokens a session, and Claude Code reads them twice. Its benefit is that an agent without native skills sees them without running a command.
- Move the long rules to docs/USAGE.md. Rejected: a pointer there costs about 18,000 tokens when followed, and an adopter's copy is not refreshed by an upgrade, while the skills are.
- Generate AGENTS.md. Rejected for D-077's reason: it is hand-written prose, and a check keeps it honest.
- Check the safeguards in every project. Rejected: an adopter may keep its own AGENTS.md.
**Consequences:**
- Positive: a session starts on about 3,500 fewer estimated tokens here and in a new project, and losing a rule or a route now fails lint.
- Negative: Codex and Gemini CLI see when to use each skill only if they run `npm run skill`. The safeguard check proves a rule is present, not that its wording is right, so rewording one means updating its pattern. An upgraded project that lacks new harness scripts fails lint until it adds them; the message says how. An adopter's own AGENTS.md can now fail for a broken reference.

### D-084: One hand-written note closes a session; the handoff is generated

**Date:** 2026-12-22
**Status:** accepted
**Context:** Closing a session meant writing the same facts by hand in a note and in `session-handoff.md`: a median of 938 words (split at white space, the note without its skills line plus the whole handoff) over ten closeouts (sessions 120 to 124, 127 and 129 to 132), 44% of them copies of commits, evidence, reviews and state that the repository already holds. The copies also went stale. In 63 of 117 sessions the handoff was older than the note. The brief compared dates only, so it did not notice four cases where two sessions closed on the same day, and it read only a field's first line, so the risks of sessions 123 to 127, written as nested bullets, never reached the next session.
**Decision:**
- A manifest key, `"singleNote": true`, turns on closing with one note. A human approved it for this repository. `create-harness` leaves it out of new projects and `harness-upgrade` does not add it: their templates still describe a handoff filled in by hand, and changing those needs its own approval.
- `progress-new` writes a block of facts into the note, between marks, from git, `.harness/state/`, the reviews and the local logs. They start at the commit that added the previous note, and what git cannot say is `unknown`. A person or agent answers four fields. `progress-update` refreshes the facts while the note is not in `HEAD`; a committed note is history.
- `session-handoff.md` is rendered from the state shards and the note with the highest number, and lint compares its whole text, as it does PROGRESS.md. Everything git says is already in the note by then, so the comparison needs no history and holds in a shallow clone, in CI and after a merge.
- A hand-written handoff is replaced only when git holds that exact text. The commands check that before they write anything.
- `clean-check` fails on a blank field and when no note names the last feature that passed the gate. A blank field passes lint, as D-053 decided for the skeleton. The second check does not catch every session that wrote no note: an earlier note that left the feature active, or named it as the next step, already names it. That was so for 20 of the last 39 features closed here. A stricter rule would change the approved declaration, so it needs a human.
- A failed `verify-feature` leaves its result in the feature's gitignored log folder and changes no state, so an interrupted session can say what failed.
- With or without the key, the brief reads nested bullets, and it orders a hand-written handoff and the note by commit instead of by date.
- A feature's approved declaration and recorded clarifications are its sprint contract. The template stays, for risks or a commit plan.
**Alternatives considered:**
- Drop `session-handoff.md`: rejected, because removing a file the contract names is a human's decision, and agents and tools already look for it.
- Generate the handoff from git at lint time: rejected, because the result would depend on the clone, the branch and the moment.
- Turn the mode on for everyone: rejected until it has closed several sessions here.
**Consequences:**
- Positive: each fact has one source, and an edited or outdated handoff fails lint instead of misleading the next session.
- Negative: `progress-update` must run after the last edit to the note, and two lanes that close at once conflict in one more generated file, solved by the same command. The facts of a failed gate exist only in the clone where it ran, until they are in a note.
- Negative: a new project gets two instructions that disagree. Its AGENTS.md says the declaration is the sprint contract; its docs/OBSERVABILITY.md, copied from a template this decision leaves alone, still says to fill one out before each feature. The feature that updates the templates must settle both this and the hand-written handoff.
- To go back: remove the key and restore the file with `git restore --source=<commit> -- session-handoff.md`.

### D-085: Closing a feature asks only for the documentation its change needs

**Date:** 2026-12-22
**Status:** accepted
**Context:** After D-084, closing a feature still took three hand-written texts besides its review: the note, `README.md` and `docs/quality-document.md`. The last closeout (feat-081) took 580 words in four files. The quality document got text in 27 of the 33 sessions from 101 to 133, a median of 86 words each time, while its module ratings changed in 3 of its 81 edits. The rubric scores of sessions 130 to 133 were identical. The `"readme"` reason of D-060 existed, but none of 81 features used it: no command offered it, and adding it after approval is a change to the declaration.
**Decision:** A human approved this declaration, and that module ratings and the rubric stop being asked for in each feature.
- `add-feature --readme "<reason>"` writes the existing `readme` key. `shape` and `clarify` ask whether a user sees the change, so the reason is approved with the rest of the declaration.
- The reason never covers a new command. `clean-check` compares the npm scripts and Make targets with those in the commit that added the previous session note, and fails while README.md and the documents under `docs/` leave one out. Naming it means `npm run <name>` or `make <name>`: the name alone may be a file, a key or a tool, as `release` and `coverage` are in the shipped guide. After the gate only README.md can still take it, because `evidence-check` refuses other documents. `docs/HARNESS.md` does not count: it lists every command by itself. Nothing is exempt, neither npm hooks nor the commands `harness-upgrade` adds. When git cannot name that commit, it says the commands were not checked.
- `docs/quality-document.md` can carry a list of the last ten verified features between two marks. `progress-update` renders it from `.harness/state/` and `.harness/reviews/`, tracked files only, so it is the same in every clone, and lint compares it. The marks turn it on; without them the hand-written line per feature of D-045 still applies. New projects get the marks from the template, and an upgrade never adds them. The list does not hide an unfilled template from the placeholder check, and does not count as uncommitted code for the gate.
- With the marks, module ratings and the rubric belong to periodic reviews. `npm run sweep` says how many features passed since the ratings table (first column `Module`) last changed, from git history, or that it cannot tell. It never fails for it.
- A caught mistake becomes the nearest test or lint check that would have caught it. An architecture rule is for a constraint that holds across the repository. This replaces the order of D-053, which put a rule first.
- The templates new projects receive say the same, and that the approved declaration and its clarifications are the sprint contract, which settles the first of the two contradictions D-084 left open: the sprint contract template keeps only what a declaration has no place for, and a new session note states the contract instead of asking for it. The hand-written handoff of new projects stays: giving them `singleNote` needs its own approval.
**Alternatives considered:**
- Generate the list without marks, or add them on upgrade: rejected, because it would write into a document each project owns.
- Drop the quality document: rejected, because removing a file the contract names is a human's decision, and its ratings are still useful when someone reviews them.
- Exempt the commands an upgrade adds: rejected here, because the approved behavior names every new npm script and Make target.
- Fail when the ratings are old: rejected, because how often to rate is a judgment, and a gate would bring back ratings filled in out of habit.
**Consequences:**
- Positive: an internal change is closed with a note and a review, and one users see adds the README. Replayed over 89 sessions of this repository, the command check finds 35 new scripts and targets in 16 sessions, all documented, and no false alert.
- Negative: ratings can grow old, as they already did; sweep makes it visible and nothing blocks on it. A new option of an existing command is not detected. The narrated summary of each feature is only in its note, its review and this log.
- Negative: an adopted project whose usage guide is an old copy must document, once, the commands a later `harness-upgrade` adds. In a simulated project that was five commands; one with the current guide got no alert.
- To go back: delete the marks and what is between them. Nothing needs migrating.
