# Session Handoff

## Current Objective

- Goal: Measured and capped cost of starting a session (feat-069).
- Current status: feat-069 passing with bound evidence on 5bf8db4 (re-run after merging master), reviewed by a fresh subagent (4 findings: 3 fixed, 1 accepted); opened with npm run pr (auto-merge), branched from origin/master. feat-070, feat-071 and feat-072 remain planned.
- Branch / commit: `feat/feat-069-session-start-cost`

## Completed This Session

- [x] `npm run context-cost`: AGENTS.md, entry file, session brief, latest note and skills list, each with characters and tokens, and their sum.
- [x] Optional `startupTokenBudget` in `.harness/manifest.json`, enforced by lint (three largest parts named); this repository's budget is 9000; not shipped to new adopters.
- [x] D-076 with both measurements; USAGE (both copies), ARCHITECTURE, AGENTS.md mirrors, README.

## Verification Evidence

| Check | Command | Result | Notes |
|---|---|---|---|
| Feature tests | `node --test --test-name-pattern=feat-069 .harness/selftest/framework-check.selftest.mjs` | PASS | 4 tests |
| Full verification | `npm run check` | PASS | before the feature commit; coverage 84.30% |
| Feature gate | `npm run verify-feature -- feat-069` | PASS | Bound evidence on 5bf8db4, after merging master (feat-073) |

## Files Changed

- `scripts/framework-check.mjs`, `scripts/create-harness.mjs`, `.harness/selftest/`, `.harness/manifest.json`, `.harness/reviews/feat-069.md`
- `package.json`, `Makefile`, `docs/HARNESS.md`, `AGENTS.md`, `docs/ARCHITECTURE.md`, `docs/USAGE.md`, `templates/docs/USAGE.md`, `DECISIONS.md`, `README.md`, `docs/quality-document.md`

## Decisions Made

- D-076: the startup read is estimated in five parts at four characters per token; this repository caps it at 9000 (7438 measured plus 20%, rounded up to 500); adopters set their own.

## Blockers / Risks

- The estimate is a floor: project docs, extra entry-file reads and the agent's system prompt are not counted.
- feat-073 (PR #149) merged first; this branch merged master and its note is progress/119.

## Next Session Startup

1. Read `AGENTS.md`, then run `./init.sh` and read the session brief it prints.
2. Read the latest note under `progress/`.
3. Before activating any feature, run `npm run clarify -- <id>`; before its gate, `npm run review -- <id>` for a fresh-context review.

## Recommended Next Step

- Let the PR merge itself, then start the next feature in a new session with the prompt `npm run pr` prints.
