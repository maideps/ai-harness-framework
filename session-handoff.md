# Session Handoff

## Current Objective

- Goal: An independent review in a fresh context is part of the gate (feat-066).
- Current status: feat-066 passing with bound evidence on 2fd9e06, reviewed by a fresh subagent (9 findings: 7 fixed, 2 accepted); opened with npm run pr (auto-merge). feat-067..071 remain planned.
- Branch / commit: `feat/feat-066-review`

## Completed This Session

- [x] `npm run review -- <id>` prints the reviewer's brief and names `.harness/reviews/<id>.md`.
- [x] verify-feature refuses a missing, malformed or unsettled review; `--skip-review` is for a person and shows in the brief.
- [x] lint validates review files; evidence-check requires a reviewed feature's review committed and settled.
- [x] Review skill rewritten; AGENTS.md, feature-cycle, USAGE, ARCHITECTURE, README, D-075.

## Verification Evidence

| Check | Command | Result | Notes |
|---|---|---|---|
| Feature tests | `node --test --test-name-pattern=feat-066 .harness/selftest/framework-check.selftest.mjs` | PASS | 11 tests |
| Harness suite | `node --test .harness/selftest/*.selftest.mjs`, `node --test evals/graders.test.mjs` | PASS | 311 and 32 |
| Full verification | `npm run check` | PASS | before each commit |
| Feature gate | `npm run verify-feature -- feat-066` | PASS | Bound evidence on 2fd9e06 |

## Files Changed

- `scripts/framework-check.mjs`, `scripts/create-harness.mjs`, `scripts/harness-upgrade.mjs`, `scripts/adoption-matrix.mjs`, `.harness/manifest.json`, `.harness/reviews/`, `.harness/selftest/`
- `evals/lib/fixture.mjs`, `evals/graders.test.mjs`
- `package.json`, `Makefile`, `skills/review/`, `skills/feature-cycle/`, `AGENTS.md`, `DECISIONS.md`, `README.md`, `docs/`, `templates/docs/USAGE.md`

## Decisions Made

- D-075: an independent review in a fresh context is part of the gate; the requirement is about context, not a particular tool.

## Blockers / Risks

- The gate makes a review happen, not makes it good; it cannot tell which context wrote the file.
- Real-agent eval tasks are not updated for the review step; no trial was run (spend).
- `npm run pr` takes its title from the latest session note even when the branch added none.

## Next Session Startup

1. Read `AGENTS.md`, then run `./init.sh` and read the session brief it prints.
2. Read the latest note under `progress/`.
3. Before activating any feature, run `npm run clarify -- <id>` and record the answers; before its gate, `npm run review -- <id>` for a fresh-context review.

## Recommended Next Step

- Let the PR merge itself, then feat-067.
