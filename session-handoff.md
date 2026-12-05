# Session Handoff

## Current Objective

- Goal: make the verification gate faster without weakening it (feat-075).
- Current status: feat-075 passed the gate with bound evidence on 2178e87. A fresh subagent reviewed it: 7 findings, 4 fixed in 55c8449, 3 accepted. The first gate run failed once on a test timeout under parallel load, which 2178e87 fixed. The PR is opened with npm run pr (auto-merge).
- Branch / commit: `claude/suspicious-archimedes-4d72c6`

## Completed This Session

- [x] framework-check.selftest.mjs split by area into eleven files plus framework-check-helpers.mjs; all 254 tests kept under the same names (260 with the new ones).
- [x] `npm run e2e` runs the adoption matrix only when the branch touches adoption files; `--full`, `check -- --full`, `HARNESS_CHECK_FULL=1` and CI always run it; verify-feature keeps the scope (`HARNESS_CHECK_FULL=gate`, the human's decision, D-080).
- [x] Changed-file lists use `--no-renames`, so a move out of templates/ or docs/ counts.
- [x] Docs: D-080, USAGE (both copies), ARCHITECTURE, AGENTS.md, README, the quality document.

## Verification Evidence

| Check | Command | Result | Notes |
|---|---|---|---|
| Layer 2 before/after | `npm run test` | PASS | 282 s before, 106 s alone and 126.5 s in the gate after |
| Matrix | `npm run e2e -- --full` | PASS | 370 s before, 238 s after; the shipped self-test cell passes in an adopter |
| Feature gate | `npm run verify-feature -- feat-075` | PASS | Bound on 2178e87; Layer 3 410 s with the matrix (the branch edits templates/) |

## Files Changed

- `scripts/framework-check.mjs`, `.harness/selftest/framework-check*.selftest.mjs`, `.harness/selftest/framework-check-helpers.mjs`, `.harness/reviews/feat-075.md`
- `DECISIONS.md`, `docs/USAGE.md`, `templates/docs/USAGE.md`, `docs/ARCHITECTURE.md`, `AGENTS.md`, `README.md`, `docs/quality-document.md`

## Decisions Made

- D-080: the self-tests run in parallel files; the adoption matrix runs only for adoption changes, also in verify-feature; CI and `--full` always run it.

## Blockers / Risks

- A runner change that breaks adopters is caught by CI's matrix, not the local gate.
- The adoption list leaves out harness-backup, skill-wrappers, harness-docs, harness-report and `.harness/selftest/`, which the matrix also exercises; widening it is a redeclare for the human.
- C: has about 3.7 GB free. Point TEMP/TMP at D: for the full check.

## Next Session Startup

1. Read `AGENTS.md`, then run `./init.sh` and read the session brief it prints.
2. Read the latest note under `progress/`.
3. New work starts with `npm run shape -- "<idea>"`.

## Recommended Next Step

- The quality layer's coverage gate reruns the whole self-test suite (140 s), duplicating Layer 2. Measuring coverage inside the test layer would cut most of what is left of Layer 3; offer it to the human as an idea to shape.
