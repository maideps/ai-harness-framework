---
name: session-handoff
description: Use when ending a session or running low on context: write the session note, update the state files and leave a clean tree the next session can start from.
---
# Session Handoff

How to end a session so the next one can pick up without confusion.

## When to Use

- End of every working session
- Before context runs low — stop, write the handoff, commit a clean checkpoint
- Before leaving a feature half-done

## Workflow

1. Start this session's note with `node scripts/framework-check.mjs progress-new "<title>"`: it writes `progress/NNN-YYYY-MM-DD.md` with the right number, date and heading, and refreshes `PROGRESS.md`. Then fill in every field it leaves blank:
   - **Mistakes caught**: `none`, or one entry per mistake caught this session (yours, a test's, review's) ending in what it became: the nearest test or lint check that would have caught it (`→ test: <name>`, `→ lint: <check>`), an architecture rule only for a constraint that holds across the repository (`→ rule: <arch rule id>`), or `→ no check possible: <reason>`; prefer adding the check now over the reason. Lint rejects an entry without one; `npm run clean-check` fails while the field is blank.
   - **Skills used**: filled in from the skills loaded with `npm run skill` since the previous note. Add any you read another way, or keep `none`; lint rejects a name that is not under `skills/`, and `npm run skill-usage` counts them.
   - **Known risk** and **Next best step**: the next session's brief prints both, nested bullets included, up to 400 characters each. Put the most important first.
2. Record decisions in `DECISIONS.md` (template at the top of the file); expand long records into `docs/decisions/`.
3. Update `README.md` when users see a change, so it describes the app as it is after this session's features: what it does, how to run it, what a user can do now. `npm run clean-check` fails until it changes after the latest verified feature, unless that feature declares `"readme": "<reason>"`. No reason covers a new command: `clean-check` fails while an npm script or Make target added since the previous note is named neither in `README.md` nor in a document under `docs/` other than `docs/HARNESS.md`. If you find it here, after the gate, name it only in `README.md`: `evidence-check` refuses any other document that changes after a feature's evidence.
4. In `docs/quality-document.md`, look for a generated list of verified features (`<!-- BEGIN GENERATED VERIFIED FEATURES -->`). With it there is nothing to write: the gate and `progress-update` keep the list, so never edit it, and module ratings and the evaluator rubric belong to a periodic review (`npm run sweep` says how many features passed since the ratings last changed). Without it, add a line that names each feature that passed this session and rate the modules it touched.
5. Update the feature's `.harness/state/<id>.json` with the new state (only via `npm run verify-feature -- <id>`).
6. Record the trace: `npm run session-end` (merges end state, files modified, decisions, verification into the session start trace in `.harness/traces/`).
7. Leave `session-handoff.md` in line with the note, after everything above. Which way depends on `singleNote` in `.harness/manifest.json`:
   - **`"singleNote": true`**: the note is the only thing you write. `progress-new` fills in its facts (features, last gate attempt, commits, files, decisions, skills) and asks for four fields; write what the facts cannot say, not a copy of them. Then run `node scripts/framework-check.mjs progress-update`: it refreshes the facts and generates `session-handoff.md` from the note. Run it again if you then change the note, `DECISIONS.md` or any other file: once the note is committed its facts are fixed, and work after that goes in a new note. Never edit the generated file or the facts, except to add a skill to Skills used.
   - **Without it**: update `session-handoff.md` by hand: current objective, completed items, verification evidence, files changed, decisions, risks, recommended next step. After any later state change, run `progress-update` to regenerate the dashboard.
8. Run `npm run clean-check`, then commit — one logical operation per commit, message explaining WHY.

## Rules

- State files are the source of truth, not chat history.
- If running low on context: do NOT rush — add a concise note under `progress/`, run `node scripts/framework-check.mjs progress-update`, and commit a clean checkpoint. A feature the gate has not passed yet stays `active`; the note's risks and next step say where it stands.
- Leave the repo clean enough that the next session can run `./init.sh` immediately.

## Quick Reference

- [ ] Session note added and `PROGRESS.md` regenerated
- [ ] "Mistakes caught" filled in: `none`, or each mistake → the test, lint check or rule it became (or why none is possible)
- [ ] "Skills used" lists the skills loaded this session, or `none`
- [ ] session-handoff.md updated, or generated by `progress-update` after the last change to the note, `DECISIONS.md` and the code (`singleNote`)
- [ ] DECISIONS.md updated if decisions were made
- [ ] README.md describes the app after this session's features; each new command is named there or under docs/
- [ ] docs/quality-document.md lists each feature that passed: by itself, or in a line you wrote where it has no generated list
- [ ] `npm run session-end` recorded
- [ ] `npm run clean-check` passes, committed
