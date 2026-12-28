# AI Harness Framework

The contract for coding agents working in this repository: how to start, the limits and the gates. Step-by-step instructions load when a task needs them, with `npm run skill -- <name>`.

## Startup Workflow

Before writing code:

1. **Confirm working directory** with `pwd` and read this file completely
2. Read `docs/STANDARDS.md` at every session start. Open other documents only when the task calls for them.
   - `docs/ARCHITECTURE.md` before changing the repository's structure, a boundary between modules or an architecture rule
   - `docs/PRODUCT.md` before changing what a user sees or when a requirement is unclear
   - `README.md` after a feature passes the gate and the README needs updating
3. **Run `./init.sh`**. It prints one line per step (full output in `.harness/logs/init/`); a `[SKIP]` line names what was not verified. If a step fails, repair it before adding new scope
4. **Follow the session brief** it prints at the end: the active feature, what can start next, stale evidence, the autonomy policy, the last session's risks and next step. Open `feature_list.json` only for the features it names
5. **Know the skills**: if your agent does not already list this repository's skills, run `npm run skill`
6. **Check for parallel work**: if more than one feature is `planned`, run `npm run lane-suggest` (read-only) and propose any independent set to a human (`parallel-lanes` skill) before picking one
7. **Review recent commits** with `git log --oneline -5`

## Working Rules

- **A human approves scope**: an idea no feature declares goes through the `shape` skill, and `npm run add-feature` runs only after the human approves the declaration. Changing a declaration is the `redeclare` stop
- **Clarify before activating**: `npm run clarify -- <id>`, record the answers, then `npm run activate -- <id>` (`clarify` skill). Never record a guess
- **WIP=1**: exactly one active feature, taken from `feature_list.json`; finish it before activating the next. Parallel lanes need human approval, and a `lane/<feature-id>` worktree may only activate its own feature
- **The declared behavior is the spec**: a test that contradicts a feature's `behavior` is a bug in the test; fix it in the same commit and say so. Stop and ask only when the behavior itself looks wrong
- **Stay in scope, keep edits surgical**: change only what the feature needs, in the file's existing style. Remove what your change left unused; note other dead code in the session note instead of deleting it
- **Build only what the behavior asks for**: no speculative options, single-caller abstractions or handling of impossible cases. Say so if you see a simpler design
- **Independent review before the gate**: commit code and docs, run `npm run review -- <id>` and give only its output to a context that did not write the change (a new session, a subagent or a person). It writes `.harness/reviews/<id>.md`; you mark each finding `[fixed <commit>]` or `[accepted: <reason>]`. Only a person uses `--skip-review` (`review` skill)
- **One logical operation per commit**, with its docs, leaving the repository consistent and `./init.sh` runnable

## Constraints

- **MUST** run `npm run check` before every commit. `npm run hooks-install` (opt-in) blocks a commit that fails lint or the architecture rules, and a push to the default branch
  <!-- enforced-by: pre-commit hook (opt-in, lint and check-arch only) and CI after push; the full check before each commit is not enforced -->
- **MUST NOT** mark a feature as `passing` manually; only `npm run verify-feature -- <id>` does
  <!-- enforced-by: typecheck (passing needs verify-feature evidence); stops shortcuts, not forgery -->
- **MUST** commit the feature's code and docs before `verify-feature`; the state shard it writes goes in the next commit
  <!-- enforced-by: verify-feature (refuses uncommitted changes) and evidence-check (CI on pull requests) -->
- **MUST NOT** skip verification layers (Layer 1 → Layer 2 → Layer 3 in order)
  <!-- enforced-by: verify-feature and npm run check (a failing layer stops the chain) -->
- **MUST** add session notes under `progress/` and regenerate `PROGRESS.md` at session end
  <!-- enforced-by: lint:progress-log and clean-check; with singleNote, clean-check also needs a note that names the last verified feature; nothing else checks that this session wrote one -->
- **MUST** update `README.md` after a feature passes, so it describes the app as it is now, not the harness. A feature with no visible change declares `"readme": "<reason>"` instead; a new command is named there or under `docs/` either way
  <!-- enforced-by: clean-check, new npm scripts and Make targets included; what the README says is not checked -->
- **MUST** keep features completable in a single session; split the ones that are not
  <!-- enforced-by: none — how much fits in a session is a judgment -->
- **MUST** clean up at every session end and sweep the whole system periodically (`npm run sweep`)
  <!-- enforced-by: clean-check (session end only); the periodic sweep is run by hand -->

## Verification

`npm run check` runs every layer in order: lint, check-arch, typecheck, test, build, e2e, verify-all, quality. A change that touches only documentation runs lint alone; `npm run check -- --full` always runs everything. PASS counts as verified, SKIP does not, FAIL stops the chain. Read the output, not only the exit code (`verification` skill).

A feature is done only when its behavior is implemented, its review has no open finding, `verify-feature` passed Layers 1 and 2 (and Layer 3 when it crosses components) and recorded the evidence, its session note is written and `./init.sh` still runs.

## Commands

`npm run help` describes every command and its arguments; `docs/HARNESS.md` is the generated inventory. `make <target>` mirrors `npm run <target>`.

## Skills

Load a skill when its moment comes, with `npm run skill -- <name>`: it prints the instructions and records the load for the session note. `npm run skill` alone says when to use each one, project skills included.

- Before a feature: `shape`, `clarify`, `parallel-lanes`
- During a feature: `feature-cycle`, `testing`, `update-docs`, `commit`
- Closing a feature: `review`, `verification`, `readme-review`, `release`
- Ending a session: `session-handoff`
- The harness itself: `adopt`, `write-skill`

## State Files

Files are the source of truth, not chat history: `feature_list.json` (declarations only), `.harness/state/<id>.json` (state and evidence, written by the gate), `progress/NNN-YYYY-MM-DD.md` (one note per session), `PROGRESS.md` (generated), `DECISIONS.md` (read before and update after an architectural decision), `session-handoff.md` (generated where the manifest sets `singleNote`).

## Autonomy

The brief prints `.harness/autonomy.json`, which says how far you go without asking:

- **merge**: `ask` leaves merging to a person after `npm run pr`; `auto` lets it enable GitHub auto-merge. Never merge by hand to get around a red or pending check
- **continue**: `ask` stops after the pull request and passes on the prompt it prints; `next-feature` starts the next unblocked planned feature on a branch stacked on this one
- **freshSessionPerFeature**: `true` starts each feature in a new session with that prompt, where your agent can; where it cannot, stop and report the prompt. `false` continues here. A branch with an open pull request is done: start from `npm run next`
- **stopFor**: always stop and ask before `spend` (money or tokens, real eval trials included), `redeclare` (changing a behavior or verification), `gate-fails-twice`, `ci-fails-twice` and `destructive` (deleting branches, data or history)
- New scope always needs a person. Only a person starts `npm run run-plan`

## Boundaries and Escalation

- Architecture rules live in `.harness/arch-rules.json` and the repository's layout in `.harness/manifest.json` and `docs/ARCHITECTURE.md`; keep them accurate in the same commit as a layout change. Consult them and `DECISIONS.md` before an architecture decision
- Every mistake caught in a session becomes the nearest test or lint check that would have caught it, named under the session note's "Mistakes caught"; an architecture rule is for a constraint that holds across the repository
- `.claude/settings.json` denies Claude Code reads of secret files; it is not a security boundary. Never add `allow` rules for sensitive actions to it. Other agents, sandboxing and MCP: `docs/TOOLS.md`
- Requirement unclear: `docs/PRODUCT.md`, then ask. A test that contradicts the declared behavior is not unclear: the behavior wins. The same failure twice: record it in the session note and ask a human
- A feature's approved declaration and its recorded clarifications are its sprint contract; add risks or a commit plan with `templates/sprint-contract.md` only when it needs them. Where `docs/quality-document.md` lists verified features itself, module ratings and the evaluator rubric belong to a periodic review, not to each feature: `docs/OBSERVABILITY.md`, which also covers session traces

## End of Session

Follow the `session-handoff` skill: start the session note with `node scripts/framework-check.mjs progress-new "<title>"` and fill in every field it leaves blank, update `README.md` for what users now see, name each feature that passed in `docs/quality-document.md` unless the document lists them itself, record risks, run `npm run clean-check` and commit, so the next session can run `./init.sh` immediately.

**If running low on context**: stop, write a short note under `progress/`, regenerate `PROGRESS.md` with `node scripts/framework-check.mjs progress-update` and commit a clean checkpoint.
