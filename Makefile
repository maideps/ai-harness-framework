.PHONY: check lint typecheck test build e2e quality check-arch verify-feature vcr session-start session-end clean-check hooks-install hooks-uninstall setup dev help lane-new lane-list lane-land lane-drop lane-suggest migrate-feature-state add-feature shape clarify activate review evidence-check check-full skill-usage skill skills-sync pr next run-plan context-cost backup-list backup-pin backup-unpin backup-restore

# Every target delegates to the Node runner (scripts/framework-check.mjs) and is
# mirrored 1:1 by an npm script, so `make check` ≡ `npm run check`.
# Stack detection is centralized in scripts/stack-detect.mjs.

## Verification scoped to the change: every layer (check-full), or only lint when the change
## touches only documentation, the other layers reported SKIP (feat-056).
## Usage: make check [FULL=1]
check:
	@node scripts/framework-check.mjs check $(if $(FULL),--full)

## Full verification — all layers in order, architecture rules right after lint.
## Layers that are not configured report SKIP and do not count as verified.
check-full: lint check-arch typecheck test build e2e verify-all quality
	@echo "=== make check-full: complete ==="
	@echo "  Any layer that reported SKIP was not configured and does not count as verified."

## Layer 1: Static analysis
lint:
	@node scripts/framework-check.mjs run-layer lint

## Layer 1b: Type checking
typecheck:
	@node scripts/framework-check.mjs run-layer typecheck

## Layer 2: Runtime tests
test:
	@node scripts/framework-check.mjs run-layer test

## Layer 3: Build verification
build:
	@node scripts/framework-check.mjs run-layer build

## Layer 3b: End-to-end tests
e2e:
	@node scripts/framework-check.mjs run-layer e2e

## Architecture constraint check
check-arch:
	@node scripts/framework-check.mjs check-arch

## Verify a specific feature by its layer definitions; needs a fresh-context review in .harness/reviews/<id>.md (feat-066)
## Usage: make verify-feature F=<id> [SKIP_REVIEW=1]  (SKIP_REVIEW is for a person; it records review: skipped)
verify-feature:
	@node scripts/framework-check.mjs verify-feature $(F) $(if $(SKIP_REVIEW),--skip-review)

## Multi-repo verification — runs repositories/*/scripts/verify (SKIP when inactive)
verify-all:
	@node scripts/framework-check.mjs verify-all

## Quality gates — opt-in metric thresholds from .harness/quality.json (SKIP when disabled)
quality:
	@node scripts/framework-check.mjs quality

## Worktree lanes (feat-010) — parallel isolated development lanes, git branch-checkout
## exclusivity is the coordination primitive (see DECISIONS.md D-017)
## Usage: make lane-new F=<feature-id>
lane-new:
	@node scripts/framework-check.mjs lane-new $(F)

## List local lane/* branches, their feature, state, and worktree path
lane-list:
	@node scripts/framework-check.mjs lane-list

## Merge a passing lane back into the current branch and clean up its worktree/branch
## Usage: make lane-land F=<feature-id>  (run from the branch you want to merge into)
lane-land:
	@node scripts/framework-check.mjs lane-land $(F)

## Abandon a lane's worktree without merging (branch is left intact)
## Usage: make lane-drop F=<feature-id>
lane-drop:
	@node scripts/framework-check.mjs lane-drop $(F)

## List features startable in parallel right now (advisory — creates no lane,
## writes no state; a human approves before any lane-new runs)
lane-suggest:
	@node scripts/framework-check.mjs lane-suggest

## Sharded feature state (feat-011) — one-time migration: moves inline
## state/evidence out of feature_list.json into .harness/state/<id>.json.
## Idempotent; safe to run on a repo that has already migrated.
migrate-feature-state:
	@node scripts/framework-check.mjs migrate-feature-state

## Add a configured feature declaration to feature_list.json.
## Usage: make add-feature ID=<feature-id> NAME=<name>
add-feature:
	@node scripts/framework-check.mjs add-feature $(ID) $(NAME)

## Before a feature is declared: the features, decisions and tracked files related to an idea, and the questions to ask (feat-068).
## Usage: make shape IDEA="<idea>"
shape:
	@node scripts/framework-check.mjs shape "$(IDEA)"

## Print a feature's clarify checklist and ambiguity flags, or record the answers in its state shard.
## Usage: make clarify F=<feature-id> [RECORD=<answers.json>]
clarify:
	@node scripts/framework-check.mjs clarify $(F) $(if $(RECORD),--record $(RECORD))

## Activate a feature after its dependencies pass and its clarifications are recorded; enforces WIP=1 immediately.
## Usage: make activate F=<feature-id> [SKIP_CLARIFY=1]
activate:
	@node scripts/framework-check.mjs activate $(F) $(if $(SKIP_CLARIFY),--skip-clarify)

## Print the brief a reviewer who did not write the change needs, and where the review goes (feat-066).
## Usage: make review F=<feature-id>
review:
	@node scripts/framework-check.mjs review $(F)

## Fail if a feature that became passing on this branch changed code after its evidence commit (run on pull requests).
## Usage: make evidence-check [BASE=<ref>]
evidence-check:
	@node scripts/framework-check.mjs evidence-check $(if $(BASE),--base $(BASE))

## Verify (check, which includes check-arch) + record (writes a verification trail to .harness/trails/)
vcr: check
	@node scripts/framework-check.mjs record-trail vcr
	@echo "=== VCR: Verify (check-arch included), Record — COMPLETE ==="

## Session lifecycle
session-start:
	@node scripts/framework-check.mjs session-trace start

session-end:
	@node scripts/framework-check.mjs session-trace end

## Clean state check (run before commit)
clean-check:
	@node scripts/framework-check.mjs clean-state-check

## Opt-in git hooks (feat-043, feat-058): lint + check-arch on every commit, commit-message rules, no push to the default branch
hooks-install:
	@node scripts/framework-check.mjs hooks-install

## Remove the harness git hooks (git's default hooks folder again)
hooks-uninstall:
	@node scripts/framework-check.mjs hooks-uninstall

## Distribution tools (feat-006) — read the manifest
create-harness:
	@node scripts/create-harness.mjs $(D)

harness-upgrade:
	@node scripts/harness-upgrade.mjs $(D)

harness-audit:
	@node scripts/harness-audit.mjs $(D)

## Upgrade backups (feat-012) — checksum-deduped, compressed, pinnable
## snapshots taken automatically before harness-upgrade overwrites CORE
## surfaces. Operate on the current directory, or on DIR when given (#145).
## Usage: make backup-list [DIR=<repo-dir>]
backup-list:
	@node scripts/harness-backup.mjs list $(DIR)

## Usage: make backup-pin F=<backup-id> [DIR=<repo-dir>]
backup-pin:
	@node scripts/harness-backup.mjs pin $(F) $(DIR)

## Usage: make backup-unpin F=<backup-id> [DIR=<repo-dir>]
backup-unpin:
	@node scripts/harness-backup.mjs unpin $(F) $(DIR)

## Usage: make backup-restore F=<backup-id|latest> [DIR=<repo-dir>]
backup-restore:
	@node scripts/harness-backup.mjs restore $(F) $(DIR)

## Observability tools (feat-007) — session reports and periodic sweep
report:
	@node scripts/harness-report.mjs

## Push this branch and open its pull request; with merge auto in .harness/autonomy.json, enable GitHub auto-merge (feat-065).
pr:
	@node scripts/framework-check.mjs pr

## The next unblocked planned feature and the prompt that starts its session in a fresh context (feat-067).
next:
	@node scripts/framework-check.mjs next

## For a person: run up to MAX headless Claude Code sessions, one per feature, with the next prompt; each spends tokens (feat-072).
## Usage: make run-plan MAX=<n> [BUDGET=<usd per session>]
run-plan:
	@node scripts/framework-check.mjs run-plan $(if $(MAX),--max $(MAX)) $(if $(BUDGET),--budget-usd $(BUDGET))

## About how many tokens an agent reads to start a session, part by part, and the budget if set (feat-069).
context-cost:
	@node scripts/framework-check.mjs context-cost

## Load a skill: print skills/NAME/SKILL.md and record the load for the session note (feat-060).
## Usage: make skill NAME=<name>   (no NAME lists the skills)
skill:
	@node scripts/framework-check.mjs skill $(NAME)

## Write .claude/skills/NAME/SKILL.md for every skill, so Claude Code offers it as /name (feat-071).
skills-sync:
	@node scripts/framework-check.mjs skills-sync

## How many sessions used each skill, and which were not used in the last DAYS days (default 30, feat-059).
## Usage: make skill-usage [DAYS=<n>]
skill-usage:
	@node scripts/harness-report.mjs skill-usage $(if $(DAYS),--days $(DAYS))

sweep:
	@node scripts/harness-sweep.mjs

## One-time dependency installation
setup:
	@node scripts/framework-check.mjs setup

## Start local development server
dev:
	@node scripts/framework-check.mjs run-layer dev

## Help
help:
	@node scripts/framework-check.mjs help
