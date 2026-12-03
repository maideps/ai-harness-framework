# Session Handoff

## Current Objective

- Goal: Run the plan unattended, one fresh session per feature (feat-072).
- Current status: feat-072 passing, with evidence bound to c1f2937. A fresh subagent reviewed it: 9 findings, 7 fixed in 661e1a7 and 2 accepted. origin/master (feat-070, feat-071, the README rewording) was merged in before the gate. The PR is opened with npm run pr (auto-merge). It was the last planned feature.
- Branch / commit: `feat/feat-072-unattended-plan`

## Completed This Session

- [x] `npm run run-plan -- --max <n> [--budget-usd <x>]` (`make run-plan MAX= BUDGET=`) runs one headless Claude Code session per feature with `npm run next`'s prompt. The session runs `claude -p` with `--output-format stream-json --verbose`, `--permission-mode dontAsk` and a fixed allow-list, plus `--max-budget-usd` when a budget is given. `CLAUDE_BIN` overrides the binary.
- [x] It writes one log per session to `.harness/logs/run-plan/` and prints one line per session, then why it stopped and a summary.
- [x] It stops after n sessions, when no prompt is printed, on a non-zero exit, or when a feature is offered again or left active. The last two are checked before the n limit.
- [x] It refuses: without a valid `--max`, with a bad budget or an unknown argument, while a feature is active, when the binary cannot start, and inside a run-plan session (`HARNESS_RUN_PLAN`).
- [x] Docs: USAGE (both copies), AGENTS.md (the mirror list, and an Autonomy line saying an agent never starts it), a line under D-074, README, the quality document.

## Verification Evidence

| Check | Command | Result | Notes |
|---|---|---|---|
| Feature tests | `node --test --test-name-pattern=feat-072 .harness/selftest/framework-check.selftest.mjs` | PASS | 5 tests, stub agent binary |
| Lint | `npm run lint` | PASS | on the merged tree, startup read under 9000 tokens |
| Feature gate | `npm run verify-feature -- feat-072` | PASS | Bound evidence on c1f2937; 397 tests, 394 pass, 3 skipped; toolchain SKIPs as before |

## Files Changed

- `scripts/framework-check.mjs`, `.harness/selftest/framework-check.selftest.mjs`, `.harness/reviews/feat-072.md`
- `package.json`, `Makefile`, `docs/HARNESS.md`, `AGENTS.md`, `docs/USAGE.md`, `templates/docs/USAGE.md`, `DECISIONS.md`, `README.md`, `docs/quality-document.md`

## Decisions Made

- D-074 gains a line: run-plan starts the fresh sessions for an agent that cannot. `--max` is required because each session spends tokens, and a person starting it approves that spend. No new D-number.

## Blockers / Risks

- No real Claude Code session has run under run-plan, since that spends tokens. Not yet confirmed against the real CLI: allow-list matching of bare commands, denied pipes, whether subagents inherit the list, and how readable the stream-json log is. The first real run should be `--max 1 --budget-usd <small>`, then reading the log for denials.
- `git commit --amend` and `--no-verify` remain possible inside a session (accepted in review).
- C: has about 300 MB free. Point TEMP/TMP at D: for the full check.

## Next Session Startup

1. Read `AGENTS.md`, then run `./init.sh` and read the session brief it prints.
2. Read the latest note under `progress/`.
3. Before activating any feature, run `npm run clarify -- <id>`; before its gate, `npm run review -- <id>` for a fresh-context review.

## Recommended Next Step

- Let the PR merge itself. Every declared feature then passes; new work starts with `npm run shape -- "<idea>"`.
