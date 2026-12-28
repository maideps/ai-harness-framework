---
name: feature-cycle
description: Use when starting or picking up work on a feature from feature_list.json: activate it, implement, review, verify through the gate and record evidence, one feature at a time.
---
# Feature Cycle

The core workflow of this harness. Everything else serves this loop.

## When to Use

- Starting any implementation work on a feature
- Picking up a partially done feature in a new session
- Deciding what "done" means before writing code

## Workflow

When the gate has passed and the session note is written, run `npm run pr`: it pushes the branch and opens the pull request, and with `merge: auto` in `.harness/autonomy.json` enables auto-merge. With `continue: next-feature`, go straight on to the next unblocked planned feature; stop only for a case in `stopFor`. With `freshSessionPerFeature: true` (the default), go on in a new session started with the prompt `npm run pr` prints, not in this conversation.

Load the other skills this loop names with `npm run skill -- <name>` (for example `npm run skill -- clarify`), not by opening their files: the command prints the skill and records the load for the session note.

1. Read `feature_list.json` — it is the source of truth, not chat history. A feature nobody declared yet starts with the `shape` skill (`npm run shape -- "<idea>"`): interview the human, and add it only once they approve the declaration. To add a feature, use `npm run add-feature -- <id> <name> [--behavior ..] [--verification ..] [--depends a,b] [--layer label=cmd] [--readme "<reason>"]` instead of hand-writing the JSON.
2. Pick exactly ONE unfinished feature. Leave every other feature alone.
3. Clarify it, then activate it. Follow the `clarify` skill: `npm run clarify -- <id>`, answer its questions from the repository or the human, record them with `npm run clarify -- <id> --record <file>`. Then `npm run activate -- <id>`; the command refuses an unclarified feature, a second active feature or unmet dependencies, and writes the state shard.
4. Confirm the contract: at most one active feature (WIP=1), and every dependency of the active feature must already be `passing`. `npm run test` enforces both.
5. Implement only that feature. Stay in scope — do not touch files unrelated to it. The feature's `behavior` is the spec: if an existing test contradicts it, the test is wrong — fix it in the same commit and say so. Stop and ask only if the behavior itself looks wrong.
6. Run `npm run check` before every commit. A layer that reports SKIP does not count as verified; a FAIL stops the chain.
7. When the behavior is implemented, commit the code and its docs (after `npm run check`), then get it reviewed by a context that did not write it. Follow the `review` skill: `npm run review -- <id>` prints the brief; a new session, a subagent or a person reads only that and writes `.harness/reviews/<id>.md`; you mark each finding `[fixed <commit>]` or `[accepted: <reason>]`.
8. Run the gate:
   ```bash
   npm run verify-feature -- <feature-id>
   ```
   The gate refuses a feature without a review file or with an open finding, runs the feature's own verification layers, refuses to pass it while dependencies are unmet, and records evidence in `.harness/state/<feature-id>.json` — feature_list.json itself is never rewritten. Never mark `passing` by hand.
   The evidence names a commit, so the gate refuses while code is uncommitted. Harness bookkeeping (`.harness/state/`, `.harness/reviews/`, `progress/`, `PROGRESS.md`, …) doesn't count; commit the shard it writes and the review file, with the session notes, in the next commit. Use `--allow-dirty` only when a human agrees: the evidence is then marked `bound: false`.
9. The gate records the trail itself (`.harness/trails/<stamp>-verify-feature-<id>.json`) on a bound pass; commit it with the shard. `npm run vcr` is only for a full-run record outside a feature.
10. Document what the change needs, and no more; `npm run clean-check` checks it:
   - `README.md`, when a user sees the change. A feature declared with a `"readme"` reason leaves it alone.
   - A new npm script or Make target, always: name it, as `npm run <name>` or `make <name>`, in `README.md` or a document under `docs/` (`docs/HARNESS.md` does not count). Do it in the feature's own commit: after the gate, `evidence-check` accepts only a change to `README.md`.
   - `docs/quality-document.md`, only where it has no generated list of verified features (`<!-- BEGIN GENERATED VERIFIED FEATURES -->`): add a line that names the feature and rate the modules it touched. Where it has the list, the gate writes it, and module ratings and the evaluator rubric belong to a periodic review, not to this loop.
11. Update docs in the same commit as the code change — no stale documentation.

## Quick Reference

- [ ] Clarifications recorded (`npm run clarify -- <id> --record <file>`)
- [ ] Exactly one feature active before starting
- [ ] Dependencies of the active feature are passing
- [ ] `npm run check` before each commit
- [ ] Code and docs committed, reviewed by a context that did not write them (`npm run review -- <id>`), every finding fixed or accepted
- [ ] `npm run verify-feature -- <id>`
- [ ] Evidence recorded in `.harness/state/<id>.json`, trail in `.harness/trails/`
- [ ] README.md updated for a change users see, each new command documented, the feature listed in `docs/quality-document.md`; `npm run clean-check` passes
- [ ] Docs updated in the same commit
