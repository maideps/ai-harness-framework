# Session Handoff

## Current Objective

- Goal: Adopters run a fast environment smoke test each session (feat-063).
- Current status: feat-062 merged (PR #87); feat-063 passing; feat-064 planned; no active feature.
- Branch / commit: `feat/feat-063-adopter-selftests`

## Completed This Session

- [x] Merged PR #87 (feat-062).
- [x] Measured adopter self-tests (129-154 s) and redeclared feat-063 before activation.
- [x] `environment.smoke.mjs` runs at `./init.sh` (about 2 s); `selftest --full` runs the whole suite.
- [x] Adoption matrix full-suite cell has its own 600 s limit.

## Verification Evidence

| Check | Command | Result | Notes |
|---|---|---|---|
| Smoke test | `node --test .harness/selftest/environment.smoke.mjs` | PASS | 4 tests, ~2 s; 1.5 s in a fresh adopter |
| Full verification | `npm run check` | PASS | |
| Feature gate | `npm run verify-feature -- feat-063` | PASS | Second run; bound evidence on cb26085; 296 self-tests |

## Files Changed

- `.harness/selftest/environment.smoke.mjs`, `scripts/framework-check.mjs`, `scripts/adoption-matrix.mjs`, `scripts/harness-upgrade.mjs`, `.harness/selftest/`
- `feature_list.json`, `AGENTS.md`, `DECISIONS.md`, `README.md`, `docs/USAGE.md`, `templates/docs/USAGE.md`

## Decisions Made

- D-072: adopters run an environment smoke test each session and the full harness suite on demand.

## Blockers / Risks

- The full suite is about 166 s in an adopter and keeps growing; watch it.

## Next Session Startup

1. Read `AGENTS.md`, then run `./init.sh` and read the session brief it prints.
2. Read the latest note under `progress/`.
3. Before activating any feature, run `npm run clarify -- <id>` and record the answers.

## Recommended Next Step

- Merge this PR, then feat-064 (compliance evals for other agents).
