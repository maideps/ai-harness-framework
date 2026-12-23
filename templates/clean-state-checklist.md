# Clean State Checklist

Run through this checklist at session end to confirm the repository is in a clean, restartable state.

---

## Before Commit

- [ ] `make lint` passes (Layer 1)
- [ ] `make test` passes (Layer 2)
- [ ] `make build` passes (Layer 3, if applicable)
- [ ] No debug artifacts (console.log, print, dump statements) remain
- [ ] No commented-out code blocks remain (remove or convert to issues)
- [ ] All new files have appropriate file headers / license

## State Files

- [ ] Session note added under `progress/`; `PROGRESS.md` regenerated with `node scripts/framework-check.mjs progress-update`
- [ ] The active feature's `.harness/state/<id>.json` updated with the new state
- [ ] `DECISIONS.md` updated with any new architectural decisions
- [ ] `session-handoff.md` filled out (for large sessions)
- [ ] `docs/quality-document.md` lists the feature that passed: the gate writes it, or a line by hand where the document has no generated list

## Startup Path

- [ ] `./init.sh` exits successfully (0)
- [ ] No manual setup steps required beyond what init.sh covers
- [ ] Dependencies are declared (package.json, pyproject.toml, go.mod, etc.)

## Git State

- [ ] `git status` shows only intentional changes
- [ ] Commit message explains WHY, not just what
- [ ] No .DS_Store, Thumbs.db, or editor temp files staged

## Documentation

- [ ] README.md describes what users now see, or the feature's declaration says why it does not change (`"readme"`)
- [ ] Each new npm script or Make target is named in README.md or a document under `docs/`
- [ ] Architecture docs match code (no stale references)
- [ ] API docs updated if public interfaces changed

## Next Session Preview

- [ ] At most one feature has `state: "active"` across `.harness/state/*.json` (WIP=1)
- [ ] The next feature in dependency order is clearly identified
- [ ] No blockers that would prevent the next session from starting

---

**Target:** All items checked before `git commit`.