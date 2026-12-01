# Session Handoff

## Current Objective

- Goal: harness-upgrade --apply-scripts moves a shipped check chain to check-full (feat-062).
- Current status: feat-061 merged (PR #86); feat-062 passing; feat-063 and feat-064 planned; no active feature.
- Branch / commit: `feat/feat-062-apply-scripts`

## Completed This Session

- [x] Merged PR #86 (feat-061).
- [x] `harness-upgrade --apply-scripts` moves a shipped `check` chain to `check-full` with a one-line textual edit, parsed back and backed up.
- [x] A customised `check` gets the two lines to write; no duplicate check-full suggestion.

## Verification Evidence

| Check | Command | Result | Notes |
|---|---|---|---|
| Upgrade tests | `node --test .harness/selftest/harness-upgrade.selftest.mjs` | PASS | 25 tests |
| Full verification | `npm run check` | PASS | |
| Feature gate | `npm run verify-feature -- feat-062` | PASS | Bound evidence on 47bdef7; 291 self-tests |

## Files Changed

- `scripts/harness-upgrade.mjs`, `.harness/selftest/harness-upgrade.selftest.mjs`
- `DECISIONS.md`, `README.md`, `docs/USAGE.md`, `templates/docs/USAGE.md`

## Decisions Made

- D-071: harness-upgrade edits package.json only to move a shipped check chain, behind `--apply-scripts`.

## Blockers / Risks

- A one-line package.json or a chain differing by a space is not edited; the two lines are printed.

## Next Session Startup

1. Read `AGENTS.md`, then run `./init.sh` and read the session brief it prints.
2. Read the latest note under `progress/`.
3. Before activating any feature, run `npm run clarify -- <id>` and record the answers.

## Recommended Next Step

- Merge this PR, then feat-063, then feat-064.
