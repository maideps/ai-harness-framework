---
name: shape
description: Use when a human brings an idea that no feature declares yet: interview them from the code and turn it into a behavior and verification they approve, before add-feature and clarify.
---
# Shape

A feature's `behavior` is the spec every later step works against: clarify reads it for gaps, the review checks the change against it, verify-feature gates it. Clarify can only settle what a declaration leaves open; it cannot fix a declaration that describes the wrong thing. Shape is the step before: it turns a vague idea into a declaration the human has agreed to, by asking the questions the code cannot answer and answering the rest from the code.

## When to Use

- A human asks for something that no feature in `feature_list.json` declares
- An idea is too vague to write a behavior for (a wish, a complaint, a one-line ticket)
- Before `npm run add-feature`: a declaration added without this step is a guess

Not for changing a feature that is already declared: that is the autonomy policy's `redeclare` stop, so ask the human.

## Workflow

1. **Print the brief.** `npm run shape -- "<idea>"` lists the features and decisions (at most 10 each) and tracked files (at most 20) that share the idea's main words, each list ranked by how rare the matched words are in it: an item matching one rare word comes before one matching several words most items contain, and a word every item contains counts for nothing. A list longer than its cap ends with "… and N more". It also prints seven fixed questions. It changes no file.
2. **Read what it found.** Open the related features, decisions and files. An existing feature may already cover the idea, or the idea may change one: say so instead of declaring a duplicate.
3. **Answer from the repository first.** For each question, look in the code, `docs/` and `DECISIONS.md`. Note each answer with the file it came from.
4. **Ask the human the rest in one message.** Every question the repository does not answer, each with the option you would pick, so they can reply "yes" or correct only what is wrong. The questions: what problem and for whom; what done looks like from outside; what is out of scope; what must not change; how it will be verified; what it depends on; whether a user will see the change.
5. **Write the declaration.** A `behavior` that says what a user can do or see when it is done, in sentences a test can check, and a `verification` that names the tests or commands checking each sentence. Keep it to what fits in one session; split a larger idea into several features with dependencies.
6. **Get approval.** Show the human the name, behavior, verification and dependencies, and when no user sees the change, the reason `README.md` stays as it is. That reason is part of what they approve, and it never covers a new command. Nothing is added until they approve it.
7. **Declare it.** `npm run add-feature -- <id> <name> --behavior "<text>" --verification "<text>" [--depends a,b] [--readme "<reason>"]`.
8. **Record architectural choices.** If shaping settled one (a new file format, a new command, a trade-off between designs), add a decision to `DECISIONS.md`.
9. **Continue with clarify.** `npm run clarify -- <id>` (the `clarify` skill) settles what the approved declaration still leaves open.

## Rules

- The human approves every declaration before it is added; an agent never declares new scope on its own.
- Never write a guess into a behavior: a question the repository cannot answer goes to the human.
- Changing a declaration later is the `redeclare` stop in `.harness/autonomy.json`: stop and ask.

## Quick Reference

- [ ] `npm run shape -- "<idea>"` read, and its related features, decisions and files opened
- [ ] Each question answered from the repository (file cited) or asked of the human in one message, with your pick
- [ ] Behavior and verification written; the idea fits one session or is split
- [ ] Human approved the declaration
- [ ] `npm run add-feature -- <id> <name> --behavior ... --verification ...` run
- [ ] Architectural choice recorded in `DECISIONS.md`, if any
- [ ] `npm run clarify -- <id>` next
