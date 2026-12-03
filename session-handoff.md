# Session Handoff

## Current Objective

- Goal: Harness skills also appear as Claude Code native skills (feat-071).
- Current status: feat-071 passing with bound evidence on 2bf8273, reviewed by a fresh subagent (5 findings: 4 fixed in 552b7ba, 1 accepted); opened with npm run pr (auto-merge), branched from origin/master. feat-072 is the last planned feature and is in progress in its own worktree.
- Branch / commit: `feat/feat-071-native-skills`

## Completed This Session

- [x] `npm run skills-sync` writes `.claude/skills/<name>/SKILL.md` for every skill: name, description (YAML double-quoted), a body that loads it with `npm run skill -- <name>`; it prunes wrappers whose skill is gone.
- [x] Lint fails on a missing, stale or extra wrapper, and on a hand-written entry with a skill's name (`lint:skill-wrappers` alone).
- [x] create-harness writes the wrappers; harness-upgrade refreshes those for shipped skills, keeps the adopter's own entries, says when to run skills-sync.
- [x] USAGE and TOOLS (both copies), write-skill, AGENTS.md mirrors, README, D-078; `.claude/skills/` declared instance.

## Verification Evidence

| Check | Command | Result | Notes |
|---|---|---|---|
| Feature tests | `node --test --test-name-pattern=feat-071 .harness/selftest/*.selftest.mjs` | PASS | 9 tests |
| Full check | `npm run check -- --full` | PASS | on 9d6835a; e2e re-run after the matrix edit |
| Feature gate | `npm run verify-feature -- feat-071` | PASS | Bound evidence on 2bf8273 |

## Files Changed

- `scripts/skill-wrappers.mjs` (new), `scripts/framework-check.mjs`, `scripts/create-harness.mjs`, `scripts/harness-upgrade.mjs`, `scripts/adoption-matrix.mjs`
- `.claude/skills/*/SKILL.md` (14 wrappers), `.harness/manifest.json`, `.harness/selftest/`, `.harness/reviews/feat-071.md`
- `package.json`, `Makefile`, `docs/HARNESS.md`, `AGENTS.md`, `docs/USAGE.md`, `templates/docs/USAGE.md`, `docs/TOOLS.md`, `templates/docs/TOOLS.md`, `skills/write-skill/SKILL.md`, `DECISIONS.md`, `README.md`, `docs/quality-document.md`

## Decisions Made

- D-078: generated wrappers in `.claude/skills/` load skills through `npm run skill`; hand-written entries are never touched; lint enforces sync; upgrade handles only shipped skills.

## Blockers / Risks

- No test runs Claude Code itself: the wrappers appeared as available skills in this session, but a `/name` run calling `npm run skill` was not observed.
- An upgrading adopter fails lint for each project skill until it runs `npm run skills-sync` (the upgrade report says so).
- feat-072 also edits AGENTS.md, Makefile, DECISIONS.md and the framework-check self-tests: whichever merges second merges origin/master, takes the next free D-number and note number, and re-runs its gate.

## Next Session Startup

1. Read `AGENTS.md`, then run `./init.sh` and read the session brief it prints.
2. Read the latest note under `progress/`.
3. Before activating any feature, run `npm run clarify -- <id>`; before its gate, `npm run review -- <id>` for a fresh-context review.

## Recommended Next Step

- Let the PR merge itself; then feat-072 (run the plan unattended) continues in its own worktree.
