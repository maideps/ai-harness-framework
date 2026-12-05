# Session Handoff

## Current Objective

- Goal: fix the three defects found by upgrading a real adopter, ai-agentops (feat-074).
- Current status: feat-074 passed the gate with bound evidence on f55d139. A fresh subagent reviewed it and raised 14 findings: 12 fixed in 1771841, 2 accepted. The PR is opened with npm run pr (auto-merge).
- Branch / commit: `feat/feat-074-adopter-upgrade-fixes`

## Completed This Session

- [x] Usage audit of the Claude Code transcripts of 8 adopters. The commands added since feat-054 had never run outside this repository; backups, lanes, sweep, report and hooks went nearly unused; skills were loaded about 18 times in total.
- [x] ai-agentops upgraded by hand to master (maideps/ai-agentops PR #15; it waits for a person to merge).
- [x] harness-upgrade keeps adopter-classified instance entries by moving them to productRoots.
- [x] `--apply-scripts` adds the missing harness scripts and make targets, keeping the adopter's bytes.
- [x] `npm run pr` describes its own branch.
- [x] Docs, D-079, and status notes on D-071 and D-074.

## Verification Evidence

| Check | Command | Result | Notes |
|---|---|---|---|
| Feature tests | `node --test --test-name-pattern=feat-074 .harness/selftest/*.selftest.mjs` | PASS | 9 new tests; 3 feat-062 tests updated |
| Feature gate | `npm run verify-feature -- feat-074` | PASS | Bound evidence on f55d139; 406 tests, 3 skipped |
| Real adopter | fixed `harness-upgrade --apply-scripts` on ai-agentops origin/main | PASS | SECURITY.md moved, commands added, check-arch passes |

## Files Changed

- `scripts/harness-upgrade.mjs`, `scripts/framework-check.mjs`
- `.harness/selftest/harness-upgrade.selftest.mjs`, `.harness/selftest/framework-check.selftest.mjs`, `.harness/reviews/feat-074.md`, `.harness/state/feat-074.json`
- `feature_list.json`, `docs/USAGE.md`, `templates/docs/USAGE.md`, `DECISIONS.md`, `README.md`, `docs/quality-document.md`

## Decisions Made

- D-079: an unclassified adopter instance entry moves to productRoots; `--apply-scripts` adds the missing commands but never changes existing ones, and leaves alone a package.json that does not round-trip or a Makefile with include; `npm run pr` uses the note only when the branch wrote it.

## Blockers / Risks

- make is not installed here, so no edited Makefile ran through make.
- ai-agentops PR #15 lacks run-plan; rerunning the fixed upgrade there adds it.
- A gate takes about 19 minutes: the 5,873-line framework-check selftest file runs serially, and the e2e matrix runs for every feature.

## Next Session Startup

1. Read `AGENTS.md`, then run `./init.sh` and read the session brief it prints.
2. Read the latest note under `progress/`.
3. No planned feature is left. A new one needs `npm run shape` and a person's approval.

## Recommended Next Step

- Speed up verification: split the framework-check selftest file, and scope the e2e matrix to changes that touch adoption. Use ai-agentops with the new commands before adding features, and remove what goes unused.
