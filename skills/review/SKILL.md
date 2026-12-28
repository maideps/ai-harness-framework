---
name: review
description: Use when a feature's code and docs are committed, before verify-feature, or when someone hands you npm run review output: a context that did not write the change reviews it; also the reviewer's checklist.
---
# Review

The agent that wrote a change shares its blind spots: it reads its own diff through the conversation that produced it, and the mistakes it could not see while writing are the ones it cannot see while reviewing. So the review comes from a context that did not write the change — a new agent session, a subagent, or a person — and that reviewer reads a brief, not the author's conversation. `verify-feature` refuses a feature until that review is written down and every finding in it is settled.

## When to Use

- After the feature's code and docs are committed, before `npm run verify-feature -- <id>`
- When you are the reviewer: someone handed you the output of `npm run review -- <id>`
- When picking up someone else's in-flight work

## Workflow

**Author** (the context that wrote the change):

1. Commit the feature's code and docs first. The brief shows the committed diff from the merge-base with the default branch; uncommitted changes are listed in a NOTE, not reviewed.
2. Run `npm run review -- <id>`. It prints the feature's declared behavior, verification, recorded clarifications, this skill's checklist, the diff, and where the review goes: `.harness/reviews/<id>.md`.
3. Hand that output, and nothing else from your conversation, to a reviewer that did not write the change: start a new agent session, spawn a subagent with the brief as its whole prompt, or ask a person. Do not summarize the change for them or say what you think is right; the brief is the point.
4. Settle every finding the reviewer wrote. Fix it and commit, then mark it `[fixed <commit>]`; or keep the code and mark it `[accepted: <reason>]`. Do not delete a finding. A fix that changes what done means is not a review fix: stop and ask for the feature's `behavior` to be edited.
5. For each mistake the review found, add the nearest test or lint check that would have caught it. An architecture rule in `.harness/arch-rules.json` is for a constraint that holds across the repository, not for one mistake. Record each one in the session note's "Mistakes caught".
6. Run `npm run verify-feature -- <id>`. It refuses while `.harness/reviews/<id>.md` is missing, malformed, or has an `[open]` finding, or a `[fixed]` commit that does not exist. Commit the review file with the state shard: it is bookkeeping, like the shard, so `evidence-check` accepts it after the evidence commit, and requires it on the pull request: a feature that passed with a review fails `evidence-check` while its review is not committed or has a finding open again.

`--skip-review` on verify-feature exists for a person who decides a change does not need a review. It records `review: skipped` in the evidence, and the session brief shows it. An agent does not skip on its own.

**Reviewer** (the context that did not write the change):

1. Read the brief top to bottom, then the repository files the diff touches. Assume the change is wrong until the evidence says otherwise.
2. Check that the diff implements the declared behavior — that feature, nothing else — and that its tests check that behavior: a test that passes against different behavior makes the gate pass for the wrong reason.
3. Go through the diff file by file: scope creep, unrelated edits (reformatting, renames, style changes to code the feature did not need), debug artifacts, commented-out code, TODOs without owners.
4. Ask whether the change is bigger than the behavior needs: abstractions with one caller, options nobody asked for, error handling for cases that cannot happen, code the change left unused.
5. Run the checks you need (`npm run check`, the feature's layers): PASS and SKIP are different results; a SKIP is not evidence. If a layer declares `captures`, open each copy of the screenshots its command writes and compare it with the declared behavior; a capture that contradicts the behavior is a finding even though every layer passed. You can read screenshots, not video: a flow whose only evidence is a recording is reported as not checked.
6. Write `.harness/reviews/<id>.md`:

   ```markdown
   Reviewer: subagent

   ## Findings

   - [open] scripts/app.mjs:42 — the empty list returns 1, the behavior says 0
   ```

   `Reviewer:` is `fresh session`, `subagent` or `person`, optionally followed by free text after a dash (`person — the maintainer`). Every list item in the section is a finding, whatever its marker or indent, and starts with `[open]`, followed by the file and line, what is wrong and why. With nothing to report, the section is the single line `none`, on its own. Say what you did not verify as a finding too, so the author decides it instead of nobody.

## Rules

- The reviewer never sees the author's conversation; the brief and the repository are enough, and anything missing from them is a finding.
- Review is adversarial: a clean review needs evidence, not the absence of objections.
- The author settles findings; only a person skips the review.
- The gate is the mechanism; this pass is the discipline. Both are required.

## Quick Reference

- [ ] The declared behavior re-read; the diff implements that feature and nothing else
- [ ] Tests check the declared behavior, not something nearby
- [ ] No scope creep, unrelated edits or debug artifacts
- [ ] Nothing speculative; untouched code left as it was; nothing the change made unused left behind
- [ ] Checks run; PASS and SKIP reported separately; captures opened, video reported as not checked
- [ ] Every finding has a file, a line and a reason; what was not verified is a finding too
- [ ] Review written to `.harness/reviews/<id>.md`: `Reviewer:` line, `## Findings` with `[open]` items or `none`
- [ ] Author: each finding marked `[fixed <commit>]` or `[accepted: <reason>]`, each mistake became a test, a lint check or a rule
