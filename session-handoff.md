# Session Handoff

## Current Objective

- Goal: Skill descriptions say when to use each skill (feat-070).
- Current status: feat-070 passing with bound evidence on bd6f6e5, reviewed by a fresh subagent (3 findings, all fixed); opened with npm run pr (auto-merge), branched from origin/master. feat-071 (depends on feat-070) and feat-072 remain planned; feat-072 runs in another worktree.
- Branch / commit: `feat/feat-070-skill-descriptions`

## Completed This Session

- [x] All 14 shipped skill descriptions start with when the skill applies, in the words a task arrives in.
- [x] Lint: every skill description contains the word `when`; AGENTS.md's `## Skills` list repeats each shipped skill's description once, word for word, and names only existing skills (`lint:skills`).
- [x] write-skill guidance, USAGE (both copies), AGENTS.md, README, D-077.

## Verification Evidence

| Check | Command | Result | Notes |
|---|---|---|---|
| Feature tests | `node --test --test-name-pattern=feat-070 .harness/selftest/framework-check.selftest.mjs .harness/selftest/agent-guidance.selftest.mjs` | PASS | 4 tests |
| Static checks | `npm run lint` | PASS | startup read about 7790 tokens, budget 9000 |
| Feature gate | `npm run verify-feature -- feat-070` | PASS | Bound evidence on bd6f6e5 |

## Files Changed

- `skills/*/SKILL.md`, `AGENTS.md`, `scripts/framework-check.mjs`, `scripts/adoption-matrix.mjs`, `.harness/selftest/`, `.harness/reviews/feat-070.md`
- `docs/USAGE.md`, `templates/docs/USAGE.md`, `DECISIONS.md`, `README.md`, `docs/quality-document.md`

## Decisions Made

- D-077: descriptions say when (lint checks the word `when`, a proxy); AGENTS.md's Skills list repeats shipped skills' descriptions, checked by lint; project skills need not be listed.

## Blockers / Risks

- The `when` check is a proxy, not proof of a good description.
- An adopter's project skill without `when` fails lint after upgrading until rewritten.
- If feat-072's PR merges first, merge origin/master here, take the next free D-number and note number, and re-run the gate.

## Next Session Startup

1. Read `AGENTS.md`, then run `./init.sh` and read the session brief it prints.
2. Read the latest note under `progress/`.
3. Before activating any feature, run `npm run clarify -- <id>`; before its gate, `npm run review -- <id>` for a fresh-context review.

## Recommended Next Step

- Let the PR merge itself; the orchestrating session starts feat-071.
