# AI Harness Framework

A general-purpose AI agent harness framework for building reliable, predictable multi-session engineering workflows. This repository serves as both the harness implementation and a reference template for bootstrapping harness-enabled projects.

## Startup Workflow

Before writing code:

1. **Confirm working directory** with `pwd`
2. **Read this file** completely
3. Read `docs/STANDARDS.md` at every session start. Open other documents only when the task calls for them.
   - `docs/ARCHITECTURE.md` before changing the repository's structure, a boundary between modules or an architecture rule
   - `docs/PRODUCT.md` before changing what a user sees or when a requirement is unclear
   - `README.md` after a feature passes the gate and the README needs updating
4. **Run `./init.sh`** to verify environment is healthy. It prints one line per step, with the full output in `.harness/logs/init/`; a `[SKIP]` line names what was not verified
5. **Read the session brief** `./init.sh` prints at the end (or run `node scripts/framework-check.mjs brief`): the active feature, what can start next, stale evidence, and the last session's risks and next step. Open `feature_list.json` only for the features it names
6. **Check for parallel work** — if more than one feature is `planned`, run `npm run lane-suggest` before picking just one. It is read-only; if it reports an independent set, propose that set (and the `parallel-lanes` skill's flow) to a human before defaulting to a single feature.
7. **Review recent commits** with `git log --oneline -5`

If baseline verification is failing, repair that first before adding new scope.

## Working Rules

- **Shape before declaring**: an idea no feature declares yet goes through `npm run shape -- "<idea>"` and the `shape` skill: interview the human from the code, write the behavior and verification, and add it with `npm run add-feature` only after the human approves the declaration. Changing a declaration later is the autonomy policy's `redeclare` stop
- **Clarify before activating**: `npm run clarify -- <id>`, answer its questions from the repository or the human, record them with `--record`, then `npm run activate -- <id>` (the `clarify` skill). Never record a guess; an answer that changes what done means goes into the feature's `behavior` first
- **One feature at a time**: Pick exactly one unfinished feature from `feature_list.json` — unless `npm run lane-suggest` found an independent, human-approved set to run in parallel lanes instead (see `parallel-lanes` skill, DECISIONS.md D-028)
- **WIP=1**: Only one feature may be active at any time (`state: "active"` or compatibility alias `status: "in_progress"` in that feature's `.harness/state/<id>.json`). Complete and move to `passing` before activating the next. On a `lane/<feature-id>` worktree lane, this is scoped per lane — a lane may only activate the feature it is named for (see `lane-new`/`lane-list`/`lane-land`/`lane-drop`, docs/ARCHITECTURE.md, and DECISIONS.md D-017).
- **Review in a fresh context before the gate**: after committing the feature's code and docs, run `npm run review -- <id>` and give its output, and nothing from your conversation, to a context that did not write the change: a new agent session, a subagent, or a person. They write `.harness/reviews/<id>.md`; you mark each finding `[fixed <commit>]` or `[accepted: <reason>]`. `verify-feature` refuses the feature until then; only a person uses `--skip-review` (the `review` skill)
- **Verification required**: Don't claim done without running verification commands
- **Update artifacts**: Before ending a session, add `progress/NNN-YYYY-MM-DD.md`, regenerate `PROGRESS.md`, and update the active feature's `.harness/state/<id>.json`
- **Stay in scope**: Don't modify files unrelated to the current feature
- **Keep edits surgical**: Inside a file you do touch, change only what the feature needs. Don't reformat, rename or "improve" nearby code, and match the file's existing style even where you would write it differently. Remove imports, functions and files that your own change left unused; mention other dead code in the session note instead of deleting it
- **Build only what the behavior asks for**: No speculative features, options or settings, no abstraction with a single caller, no error handling for cases that cannot happen. Write the smallest change that meets the declared behavior. If you see a simpler design than the one the feature implies, say so in the session note rather than building the larger one
- **The declared behavior is the spec**: a feature's `behavior` in `feature_list.json` defines done. A test that contradicts it is a bug in the test — fix the test in the same commit and say so in the commit message and session note. Stop and ask only when the declared behavior itself looks wrong
- **Leave clean state**: Next session must be able to run `./init.sh` immediately
- **One logical operation per commit**: The repo must be in a consistent state after every commit
- **Update docs with code**: No stale documentation — update docs in the same commit as the code change

## Constraints

<!-- source: harness-engineering-template L03 — consistent-state predicate must be verifiable -->
<!-- why: without explicit MUST/MUST NOT rules, agents drift from the prescribed workflow -->

- **MUST** run `make check` (or equivalent verification) before every commit. `npm run hooks-install` (opt-in) makes git block a commit whose lint or architecture rules fail, or whose message breaks the enabled rules in `.harness/commit-rules.json`, and refuses a push to the default branch; it runs only those fast checks, so the full check stays this step
  <!-- enforced-by: pre-commit hook (opt-in; lint and check-arch only) and CI after push — nothing enforces the full check before each commit -->
  <!-- source: harness-engineering-template L03 — repo must have a verifiable consistent-state predicate -->
- **MUST NOT** mark a feature as `passing` manually — use `make verify-feature F=<id>` or the documented verification path
  <!-- enforced-by: typecheck (a passing feature needs evidence from verify-feature, backed by its trail when bound) — stops shortcuts, not forgery: a copied old-format summary or a forged trail still passes -->
- **MUST** commit the feature's code and docs before `verify-feature` — it refuses uncommitted changes outside harness bookkeeping, so its evidence names the commit that passed; the state shard it writes goes in the next commit
  <!-- enforced-by: verify-feature (refuses uncommitted changes outside harness bookkeeping, before and after the layers, and a HEAD that moved while they ran) and evidence-check (CI on pull requests: a feature that became passing fails when code changed after its evidence commit) -->
  <!-- source: feat-030, D-041 — evidence recorded on a dirty tree named a commit that did not hold the verified code -->
  <!-- source: harness-engineering-template L08 — state transitions must go through the harness gate -->
- **MUST** add session notes under `progress/` and regenerate `PROGRESS.md` at session end
  <!-- enforced-by: lint:progress-log (PROGRESS.md must match progress/) and clean-check (the latest note's Mistakes caught is filled in) — nothing checks that a new note was written this session -->
  <!-- source: harness-engineering-template L05 — durable cross-session continuity requires written handoff -->
- **MUST** update `README.md` after a feature passes the gate, so it describes the app being built as it is now (what it does, how to run it, what a user can do) — not the harness. A feature whose users see no change declares `"readme": "<reason>"` in `feature_list.json` instead
  <!-- enforced-by: clean-check (README.md must change in or after the latest verified feature's commit, unless that feature declares readme) — what the README says is not checked -->
- **MUST NOT** skip verification layers (Layer 1 → Layer 2 → Layer 3 in order)
  <!-- enforced-by: verify-feature (runs every declared layer in order, stops at the first failure) and npm run check (a failing layer stops the chain) -->
  <!-- source: harness-engineering-template L09 — each layer gates the next; skipping produces false confidence -->
- **MUST** keep features completable in a single session — if a feature spans multiple sessions, split it
  <!-- enforced-by: none — how much fits in a session is a judgment; nothing records which sessions worked on a feature -->
  <!-- source: harness-engineering-template L08 — multi-session features lose context and degrade VCR -->
- **MUST** follow dual-mode cleanup: immediate cleanup at every session end + periodic (weekly/monthly) full-system sweep for structural drift
  <!-- enforced-by: clean-check (session-end cleanup) — the periodic sweep (npm run sweep) is run by hand; nothing schedules or checks it -->
  <!-- source: harness-engineering-template L12 — structural drift accumulates silently without periodic sweeps -->

## State Files

Agents must read and update these files — they are the source of truth, not chat history:

| File | Purpose | When to Read | When to Update |
|---|---|---|---|
| `feature_list.json` | Feature declarations (id, behavior, dependencies, layers) | Session start | When features are added, split, or redefined |
| `.harness/state/<id>.json` | That feature's mutable state (state, evidence) | Session start | After every feature state change |
| `PROGRESS.md` | Generated current-state dashboard and session index | Session start | Regenerate at session end |
| `progress/NNN-YYYY-MM-DD.md` | One session's durable notes | Session start | Session end |
| `claude-progress.md` | Compatibility alias for progress tracking | Session start (if used) | Session end (if used) |
| `DECISIONS.md` | Architectural decisions log | Before major decisions | After any architectural decision |
| `session-handoff.md` | Multi-session handoff notes | Session start (if present) | Session end (for large sessions) |

## Definition of Done

A feature is done only when ALL of the following are true:

- [ ] Target behavior is implemented
- [ ] Required verification actually ran (tests / lint / type-check / build)
- [ ] Layer 1 (syntax/static checks) passes
- [ ] Layer 2 (runtime behavior/tests) passes
- [ ] Layer 3 (system confirmation/e2e) passes when crossing component boundaries
- [ ] Evidence recorded in `.harness/state/<id>.json` and session notes in `progress/`
- [ ] Repository remains restartable from `./init.sh`

## Verification Commands

```bash
# Full verification (recommended) — make and npm forms are 1:1 mirrors
make check        # or: npm run check
```

Required checks (each with its npm mirror):
- `make lint` / `npm run lint` — Static analysis and code style
- `make typecheck` / `npm run typecheck` — Type checking (if applicable)
- `make test` / `npm run test` — Unit and integration tests
- `make build` / `npm run build` — Production build verification
- `make e2e` / `npm run e2e` — End-to-end tests (required for cross-component changes)
- `make quality` / `npm run quality` — Opt-in metric gates from `.harness/quality.json` (coverage, mutation score, …); SKIP while disabled

Other mirrors: `check-full` (every layer, never docs-scoped), `check-arch`, `verify-feature` (`npm run verify-feature -- <id> [--skip-review]`), `shape` (`npm run shape -- "<idea>"`), `clarify` (`npm run clarify -- <id> [--record <file>]`), `activate` (`npm run activate -- <id>`), `review` (`npm run review -- <id>`), `evidence-check` (`-- --base <ref>`; CI runs it on pull requests), `verify-all`, `lane-new` (`-- <id>`), `lane-list`, `lane-land` (`-- <id>`), `lane-drop` (`-- <id>`), `lane-suggest`, `migrate-feature-state`, `add-feature` (`-- <id> <name>`), `vcr`, `harness-docs`, `create-harness`, `harness-upgrade`, `harness-audit`, `backup-list`, `backup-pin` (`-- <id>`), `backup-unpin` (`-- <id>`), `backup-restore` (`-- <id>`), `report`, `pr`, `next`, `run-plan` (`-- --max <n> [--budget-usd <x>]`; a person only), `context-cost`, `skill` (`-- <name>`), `skills-sync`, `skill-usage` (`-- --days <n>`), `sweep`, `session-start`, `session-end`, `clean-check`, `hooks-install`, `hooks-uninstall`, `setup`, `dev`, `help`.

`make check` runs `check-full`: all layers in order (lint → check-arch → typecheck → test → build → e2e → optional verify-all → optional quality). When every file the branch changed (against its merge-base with the default branch, plus uncommitted and untracked files) is documentation — under `docs/`, or a `.md` file outside `skills/` and `templates/` — it runs only lint and reports the other layers as SKIP, not verified; `make check FULL=1` / `npm run check -- --full` runs them all. `verify-feature` and CI never scope (feat-056, D-066); in this repository `e2e` runs the adoption matrix only for a change to adoption files, always under CI or `--full` (D-080). the architecture rules run right after lint, so a rule violation fails the check before the slower layers start. The multi-repo layer reports SKIP when its markers are absent, and the quality layer while `.harness/quality.json` is disabled; other unconfigured layers also report SKIP and do not count as verified. A failing layer stops the chain. Both surfaces delegate to the same Node runner (`scripts/framework-check.mjs`); `npm run check` is the make-free entrypoint.

## Architecture Boundaries

- Document architectural constraints in `.harness/arch-rules.json`
- The reusability seam contract lives in `.harness/manifest.json` and `docs/ARCHITECTURE.md` — keep both accurate in the same commit as any repository layout change
- Run `make check-arch` to enforce layer dependencies and invariants
- Every new error category caught in review becomes a rule in `.harness/arch-rules.json` (a `forbid` rule when a pattern describes it), and the session note's "Mistakes caught" names it
- See [Architecture Docs](docs/ARCHITECTURE.md) for the full layer model

## Observability

- Complete a sprint contract (`templates/sprint-contract.md`) before starting each feature
- Session traces are recorded to `.harness/traces/` via `make session-start` / `make session-end`
- Score completed sprints against `templates/evaluator-rubric.md` — every dimension must reach B or above
- See [Observability Docs](docs/OBSERVABILITY.md) for the full protocol

## Tools and MCP

- `.claude/settings.json` denies Claude Code reads of secret files (`.env` variants, `~/.ssh`, `~/.aws`, …); every other permission stays at the tool's own default. It is not a security boundary: scripts can still open those files
- Codex and Gemini CLI get no shipped permission file; `docs/TOOLS.md` says how to get the same protection there, and how to opt into Claude Code's OS sandbox
- Never add `allow` rules for sensitive actions (writes outside the project, network, installs, pushes) to the shared settings file — it applies to every teammate
- MCP integrations and permitted capabilities are documented in `docs/TOOLS.md`

## Autonomy

`.harness/autonomy.json` says how far you go without asking (the session brief prints it). Read it at session start and follow it:

- **merge**: `ask` — open the pull request with `npm run pr` and leave merging to a person. `auto` — `npm run pr` also enables GitHub auto-merge, which merges only when the base branch's required checks pass. Never merge by hand to get around a red or pending check.
- **continue**: `ask` — stop after the pull request and report, passing on the prompt `npm run pr` prints so a person can start the next feature's session. `next-feature` — start the next unblocked planned feature right away, on a branch stacked on the one just opened, without asking.
- **freshSessionPerFeature**: `true` (the default) — a long conversation degrades your attention, so each feature starts from a fresh context. After `npm run pr`, end this conversation and start the next feature in a new session with the prompt `npm run pr` (or `npm run next`) prints, where your agent can (a new session or a new chat); where it cannot, stop and report the prompt. `false` — continue in the same conversation. When the session brief says the current branch already has an open pull request, that branch's work is done: start new work from `npm run next`. A person can run the plan unattended with `npm run run-plan`, which starts one headless session per feature; it spends tokens, so you never start it.
- **stopFor**: always stop and ask, whatever the two settings say, for each case listed: `spend` (anything that costs money or tokens, real eval trials included), `redeclare` (changing a feature's behavior or verification), `gate-fails-twice` and `ci-fails-twice` (the same failure twice in a row), `destructive` (deleting branches, data or history beyond a normal merge). `spend` and `destructive` cannot be removed; lint rejects a policy without them.
- New scope (a feature nobody declared) always needs a person, whatever the policy says.

## Skills

Skills are reusable capability packs in `skills/` — one folder per skill, each with a `SKILL.md` (frontmatter: name and description; sections: When to Use, Workflow, Quick Reference). Load the relevant skill when starting that kind of work, with `npm run skill -- <name>` (`npm run skill` alone lists them). It prints the skill's `SKILL.md` and records the load in a local log, so the session note's "Skills used" fills itself in; opening the file directly works but leaves no record. This is the same for every agent, since every agent that can run the harness can run a command:

- `feature-cycle` — Use when starting or picking up work on a feature from feature_list.json: activate it, implement, review, verify through the gate and record evidence, one feature at a time.
- `shape` — Use when a human brings an idea that no feature declares yet: interview them from the code and turn it into a behavior and verification they approve, before add-feature and clarify.
- `clarify` — Use before activating a feature, when its declaration leaves something open: answer each question from the repository or the human and record the answers in its state shard.
- `verification` — Use before every commit and before calling a feature done or opening its pull request, when you run npm run check or verify-feature: run the gates honestly and read their output, not just exit codes.
- `session-handoff` — Use when ending a session or running low on context: write the session note, update the state files and leave a clean tree the next session can start from.
- `adopt` — Use when setting up the harness in a new or existing project, or re-syncing one after a harness upgrade: place templates per the manifest and declare product roots.
- `parallel-lanes` — Use when more than one feature is planned and you wonder whether they can run at the same time: propose a parallel-lane plan and wait for a human to approve each state-changing step.
- `release` — Use before reporting work done or tagging a release, when the change is finished: full verification, an evidence trail and a clean committed tree.
- `commit` — Use when you are about to commit or split a change into commits: one logical operation per commit, with a message that explains why.
- `review` — Use when a feature's code and docs are committed, before verify-feature, or when someone hands you npm run review output: a context that did not write the change reviews it; also the reviewer's checklist.
- `testing` — Use when starting a feature or fixing a bug, before writing its code, or when the gate is slow or flaky: which tests go in which layer, acceptance tests from the declared behavior, judging test quality.
- `update-docs` — Use when a change touches a command, file layout or workflow the docs describe: update the manifest, architecture and guides in the same commit.
- `readme-review` — Use when a feature has passed the gate, or lint reports a README problem: contrast README.md with the repository so it says exactly what the app does now, nothing more, nothing less.
- `write-skill` — Use when adding a skill or rewriting a skill's description: the SKILL.md format, how to write a description that says when to load it, and how lint validates it.

Project skills may be added under `skills/` and need not appear in this list. The lint layer validates every skill's structure and that its description says when to use it, and checks that this list repeats each shipped skill's description; see the `write-skill` skill for the format.

## End of Session

Before ending a session:

1. Run `make clean-check` — confirms build passes, no debug artifacts, progress updated
2. Start the session note with `node scripts/framework-check.mjs progress-new "<title>"` (it picks the number, date and heading lint requires, writes the sections and refreshes `PROGRESS.md`), then fill in every section; after any later state change run `node scripts/framework-check.mjs progress-update`
3. Keep `feature_list.json` declaration-only; feature state belongs in `.harness/state/<id>.json`
4. Fill in the note's "Mistakes caught": `none`, or one entry per mistake you or review caught this session, ending in what it became — `→ rule: <arch rule id>`, `→ test: <name>`, `→ lint: <check>`, or `→ no check possible: <reason>`. Turn the mistake into that check in this session when you can. Lint rejects an entry without one, and `clean-check` fails while the section is blank. "Skills used" is filled in from the skills loaded with `npm run skill` since the previous note; add any you read another way, or leave `none` (`npm run skill-usage` counts them)
5. Update `README.md` for each feature that passed this session, following the `readme-review` skill: it describes the app being built — what it does, how to run it, what a user can do now — and says nothing more or less than the repository does. Write for a reader of the app, not of the harness. `npm run lint` checks its structure and that every command, link and path it names exists. `clean-check` fails until README.md changes after the latest verified feature; a feature with no user-visible change declares `"readme": "<reason>"` in `feature_list.json` instead
6. Update `docs/quality-document.md`: name each feature that passed this session (its id, what changed, which modules) and rate those modules A/B/C/D — `clean-check` fails until every gate-verified feature is mentioned
7. Record any unresolved risks or blockers
8. Commit with descriptive message explaining WHY, not just what
9. Leave repo clean enough for next session to run `./init.sh` immediately

**If running low on context**: Do NOT rush to finish — stop, add a concise note under `progress/`, regenerate `PROGRESS.md`, and commit a clean checkpoint.

## Escalation

If you encounter:
- **Architecture decisions**: Consult `docs/ARCHITECTURE.md` and `DECISIONS.md` first, then `docs/decisions/`
- **Unclear requirements**: Check `docs/PRODUCT.md` if present, otherwise ask user. A test that contradicts the declared behavior is not unclear requirements: the behavior wins (see Working Rules)
- **Repeated test failures**: Update `PROGRESS.md`, flag for human review
- **Scope ambiguity**: Re-read `feature_list.json` for definition of done