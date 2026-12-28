# AI Harness Framework

[![CI](https://github.com/maideps/ai-harness-framework/actions/workflows/ci.yml/badge.svg)](https://github.com/maideps/ai-harness-framework/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**Your AI coding agent doesn't get to decide when a feature is done. A gate does.**

This is a **repository harness** for AI coding agents: the instructions, state files and verification commands that live inside your repository and keep the agent on track. Add it to a project and your coding agent works the way a careful engineer would: one feature at a time, reviewed by someone who didn't write it, proven by checks that actually ran, and written down so the next session starts exactly where this one stopped.

"Harness" here does not mean an agent runtime: the harness runs alongside Claude Code, Codex or Gemini CLI, not instead of them. It is not a benchmark or evaluation harness either, and not a library for building agents. Your agent reads its rules at the start of every session and has to go through its commands to change a feature's state.

Works with any coding agent that reads `AGENTS.md` and can run shell commands. Its behavior is measured with Claude Code; Codex and Gemini CLI are wired up but not measured ([Agent Compatibility](docs/TOOLS.md#agent-compatibility)). It detects node, python, go and rust projects and runs their own checks; for jvm and dotnet projects it runs the tests. Any other tool can be chained into a layer.

![An agent's feature is refused by the verification gate, fixed, then recorded as passing](docs/demo/demo.gif)

## Table of Contents

- [The idea in one minute](#the-idea-in-one-minute)
- [What the harness does](#what-the-harness-does)
- [What it looks like](#what-it-looks-like)
- [Quick Start](#quick-start)
- [Features](#features)
- [How It Works](#how-it-works)
- [Definition of Done](#definition-of-done)
- [Feature Roadmap](#feature-roadmap)
- [Working on the Framework Itself](#working-on-the-framework-itself)
- [Documentation](#documentation)
- [License](#license)

## The idea in one minute

Coding agents write code quickly. The work around the code is where they slip:

- **They forget.** Every new session starts from zero, so you explain the project again.
- **They say "done" too early.** The tests never ran, or a check that was skipped got reported as passing.
- **They sprawl.** You end up with three half-finished features instead of one finished one.
- **They collide.** Two agents in the same checkout overwrite each other's work.

The harness answers all four with one rule: **an agent cannot mark its own work as done.** A feature becomes `passing` only through `verify-feature`, and only when:

1. its checks passed, in order: lint, types, tests, build, end-to-end (a check that is not set up is reported SKIP, never counted as PASS);
2. a context that did not write the change (a new session, a subagent or you) reviewed it, and every finding is fixed or accepted;
3. the evidence is saved in `.harness/state/<id>.json`, naming the commit it verified.

Everything else supports that rule. Work is declared as features before it starts, one feature is active at a time, and all state lives in files rather than in chat, so any later session, or another agent, can continue it.

**It is for you if** you use a coding agent on a real repository across many sessions and have been burned by a "done" that wasn't. **It is not for** one-off scripts or single prompts: it adds steps that pay off over many sessions, not one.

## What the harness does

It adds a small set of files and commands to your repository. Every agent session follows them.

| Problem | What the harness does |
|---|---|
| Forgetting | Progress lives in files, not in chat: `feature_list.json`, `PROGRESS.md`, `progress/`, `DECISIONS.md`. Each session starts with `./init.sh` and continues from the recorded state. |
| "Done" too early | A feature becomes `passing` only through `verify-feature`, which runs its checks in order and saves the evidence. A check that didn't run is reported as SKIP, never as PASS. |
| Grading its own work | Before the gate, a context that did not write the change (a new agent session, a subagent or you) reviews it from the brief `npm run review` prints. `verify-feature` refuses the feature until that review is written and every finding in it is fixed or accepted. |
| Building the wrong thing | An idea no feature declares yet starts with `npm run shape`, which lists the few features, decisions and files it most likely touches (those sharing its rarest words come first) and the questions to settle. The agent answers what the code answers, asks you the rest, and adds the feature only after you approve its declaration. |
| Guessing | Before a feature is activated, `npm run clarify` lists what its declaration leaves open. The agent answers from the repository or asks you, and the answers are kept with the feature. |
| Sprawl | One active feature at a time, in dependency order. |
| Collisions | Agents working in parallel each get their own git worktree and branch. |

## What it looks like

These are the commands your agent runs. This project has a runtime suite and an additional acceptance test for `feat-002` that fails until the code is fixed. `…` marks lines left out.

```console
$ npm run -s activate -- feat-001
FAIL: cannot activate feat-001: feature feat-002 is already active

$ npm run -s verify-feature -- feat-002
…
[FAIL] .harness/reviews/feat-002.md is missing — feat-002 has not been reviewed by a context that did not write it
…

$ npm run -s review -- feat-002 > review-brief.md
$ # a new session, a subagent or a person reads only the brief and writes .harness/reviews/feat-002.md
$ npm run -s verify-feature -- feat-002
…
  [PASS] Layer 1: Static checks (137 ms)
  [PASS] Layer 2: Runtime tests (134 ms)
  [PASS] Layer 3: System confirmation (1.1 s)
…
  not ok 1 - greet() returns hi
    error: "'hello' == 'hi'"
…
  [FAIL] Layer 2b: App tests (93 ms) — full output: .harness/logs/feat-002/04-layer-2b-app-tests.log

Repair hint: Fix Layer 2b: App tests failures and rerun the layer command.

=== Feature feat-002: VERIFICATION FAILED ===

$ # after the fix
$ npm run -s verify-feature -- feat-002
…
  [PASS] Layer 2b: App tests (109 ms)

=== Feature feat-002: ALL LAYERS PASS ===
Note: these layers reported SKIP inside a passing run: Layer 3: System confirmation
PASS: Recorded passing evidence for feat-002
Evidence recorded in .harness/state/feat-002.json
```

The SKIP note comes from steps a new project hasn't set up yet: its own end-to-end tests, the optional multi-repo check and the opt-in quality gates. The harness reports them as skipped instead of counting them as passes. Its own tests are not part of every check either: `./init.sh` runs a two-second environment smoke test once per session, and `node scripts/framework-check.mjs selftest --full` runs the full harness suite on demand.

## Quick Start

You need Node.js 18 or newer. The harness runs on Node whatever your project's stack is. Make is optional: every make target has an `npm run` equivalent.

```bash
# 1. Get the framework
git clone https://github.com/maideps/ai-harness-framework.git

# 2. Add the harness to a project (a new folder or one you already have)
node ai-harness-framework/scripts/create-harness.mjs my-project
# If you already have a package.json or Makefile, preview the missing commands,
# review the output, then add them from this same directory.
node ai-harness-framework/scripts/harness-upgrade.mjs my-project --scripts-only --dry-run
node ai-harness-framework/scripts/harness-upgrade.mjs my-project --scripts-only
cd my-project

# 3. Describe your project in README.md, docs/PRODUCT.md and docs/quality-document.md.
#    While they still match the templates, ./init.sh warns and npm run check fails. That's on purpose.

# 4. Keep your existing test command or connect your test suite in package.json.
#    Refresh the command reference after editing scripts.
npm run harness-docs
./init.sh
npm run check
```

A new project can start with `[SKIP] Product tests`. A valid feature graph and a single active feature do not prove your code works. To close a code feature, connect the product suite to `npm run test`. For Node, one option is `"test": "node scripts/framework-check.mjs test && node --test"`. For changes across components, declare `--layer "Required e2e=npm run e2e"` and connect the project's end-to-end tests. [See how to configure these checks](docs/USAGE.md#connect-the-product-tests-before-closing-a-feature).

Then open the project in your agent and ask it to work on the next feature. It reads `AGENTS.md` (Claude Code reads `CLAUDE.md`, Gemini CLI reads `GEMINI.md`; both point to `AGENTS.md`) and follows the loop: pick one feature (a new idea first goes through `npm run shape -- "<idea>"`, and you approve its declaration), `npm run clarify -- <id>` to answer what its declaration leaves open and record the answers, `npm run activate -- <id>`, implement and commit it, `npm run review -- <id>` and hand the brief to a context that did not write the change (a new session, a subagent or you), settle the review's findings, `npm run verify-feature -- <id>`, write the session notes.

In Claude Code the harness skills are also native skills: `create-harness` writes a wrapper for each one in `.claude/skills/`, so Claude Code offers a skill when its description matches the task, and you can run one yourself, for example `/feature-cycle` to start the loop or `/review` for the reviewer's checklist. After adding a skill of your own under `skills/`, run `npm run skills-sync`.

- **Adding it to an existing project?** `create-harness` keeps existing files. `--scripts-only` adds missing npm scripts and Make targets while preserving your agent manuals and existing commands. Use the copy of the tool in the framework checkout, as shown above. It reads the command list from that checkout. Repeating the operation adds nothing once the commands are present. Where you already have a `lint`, `typecheck`, `test` or `build` script, chain the two instead of replacing yours ([how](docs/USAGE.md#replacing-lint-typecheck-test-or-build-without-losing-the-harnesss-own-checks-25)).
- **On Windows?** Use Git Bash for `./init.sh`.
- **Optional add-ons:** `--with devcontainer` (the same container for every agent), `--with mcp` (shared MCP servers), `--with multi-repo` (one verification across several repositories). See the [Usage Guide](docs/USAGE.md).

## Features

### Nothing is done until the gate says so

- **Layered verification**: Three verification gates (static checks → runtime tests → system confirmation) that must pass in order before any feature is considered done
- **Checks scoped to the change**: when a branch changes only documentation, `npm run check` runs lint in seconds and reports the other layers as SKIP, not verified; any other change, `npm run check-full`, `verify-feature` and CI run every layer. In this repository the e2e layer runs the adoption matrix only when the branch changes adoption code (create-harness, harness-upgrade, the matrix, stack-detect, the manifest or `templates/`); `npm run e2e -- --full`, `npm run check -- --full` and CI always run it
- **Review in a fresh context**: `npm run review -- <id>` prints the declared behavior, clarifications, checklist and diff a reviewer needs, and nothing from the author's conversation; the review goes in `.harness/reviews/<id>.md`, lint checks its shape, `verify-feature` refuses a feature without one or with an open finding, and `evidence-check` requires it committed on the pull request. `--skip-review` is for a person and shows in the session brief
- **Evidence you can trust**: a feature is `passing` only with evidence written by `verify-feature` (`typecheck` rejects a hand-marked state), and on a pull request `npm run evidence-check` fails if a feature that became passing on the branch had its code changed after the commit its evidence names (CI runs it in this repository and in the workflow it ships); every MUST rule in AGENTS.md names the gate that enforces it
- **Visual evidence**: a layer can declare `captures` (e.g. e2e screenshots); `verify-feature` keeps the ones written during the run as hashed evidence, and the skills tell agents to look at them before committing and at the gate
- **Architecture enforcement**: Codified layer dependency rules and banned patterns (`forbid` rules, reported as file:line) in `.harness/arch-rules.json`, enforced via `make check-arch` / `npm run check-arch` and on every `npm run check`
- **Caught mistakes become checks**: each session note lists the mistakes caught and what each became (the nearest test or lint check, an architecture rule when the constraint holds across the repository, or why no check is possible); lint rejects an entry without one and `clean-check` fails while the section is blank
- **Documentation in proportion to the change**: a feature that no user sees declares why with `npm run add-feature -- <id> <name> --readme "<reason>"` and closes without touching the README. A new npm script or Make target is the exception: `clean-check` fails until the README or a document under `docs/` names it as `npm run <name>` or `make <name>`. The gate lists the last ten verified features in `docs/quality-document.md` by itself (commit, date, result per layer, SKIPs, review findings) where the document has the marks, as in new projects, and `npm run sweep` says how many features passed since anyone last rated the modules. See [What closing a feature documents](docs/USAGE.md#what-closing-a-feature-documents)
- **Opt-in quality gates**: `make quality` / `npm run quality` enforces metric floors declared in `.harness/quality.json` — coverage presets per stack, and any command that prints a number (mutation score, eval accuracy); disabled by default, SKIP while off
- **Opt-in git hooks**: `npm run hooks-install` makes git run lint and the architecture rules before every commit and block it on failure, refuse a push to the default branch (unless `HARNESS_ALLOW_DEFAULT_PUSH=1`), and check commit messages against `.harness/commit-rules.json` once you enable it, for every agent and human in that clone; it never replaces existing hooks

### Decide what to build before building it

- **From an idea to a declaration**: `npm run shape -- "<idea>"` lists up to 10 declared features, 10 decisions in `DECISIONS.md` and 20 tracked files that share the idea's main words (matched at word starts, `invoice_export` and `exportInvoice` included), each with the words it matched, rarest first: a word most items contain counts for little and a word in every item for nothing, so a broad word does not bury the few items that share a rare one; then seven questions a declaration must settle; it changes no file. The `shape` skill turns the answers into a behavior and verification you approve before `add-feature` adds them
- **Feature-driven development**: All work is tracked as discrete features in `feature_list.json` with explicit dependencies and verification criteria
- **WIP=1 constraint**: Only one feature is active at a time—complete it before starting the next

### Pick up where the last session stopped

- **Durable cross-session continuity**: Per-session notes in `progress/` and a generated `PROGRESS.md` dashboard keep context concise and in sync with feature state; `./init.sh` prints one line per check, with the full output in a local log, and ends with a short session brief (active feature, what can start next, stale evidence, the last session's risks and next step) so a new session doesn't read every file. The brief says to ignore a hand-written `session-handoff.md` that is older than the last note
- **One hand-written note per session** (opt-in): with `"singleNote": true` in `.harness/manifest.json`, `progress-new` fills in the features, last gate attempt, commits, files, decisions and skills of the session, and asks only for mistakes, unrecorded decisions, risks and the next step; `session-handoff.md` is generated from that note. `clean-check` fails while a field is blank or when no note names the last feature that passed the gate. See [One note per session](docs/USAGE.md#one-note-per-session)
- **One session per feature**: a long conversation degrades an agent's attention, so with `freshSessionPerFeature` (on by default in `.harness/autonomy.json`) each feature starts in a new conversation: `npm run next` prints the next unblocked planned feature and the exact prompt that starts its session (or says the plan is done, or which dependencies are still unmet, naming one that passes only on stale evidence), `npm run pr` ends with the same prompt, and the session brief flags a branch whose pull request is already open (through the GitHub CLI, silently skipped without it)
- **Run the plan unattended**: `npm run run-plan -- --max <n> [--budget-usd <x>]` starts the sessions itself, for a person whose agent cannot: one headless Claude Code session per feature with `npm run next`'s prompt, up to `n` sessions (each spends tokens; `--budget-usd` caps each session). Sessions get no permission prompts, only a fixed allow-list of harness commands and local git steps, and each session's transcript goes to a log file. It prints one line per session, naming its log, and stops when the plan is done, after `n` sessions, when a session fails, or when a feature is left active or offered twice. A session cannot start a nested run, and an agent never starts one
- **A short contract for agents**: `AGENTS.md` holds what every session needs (how to start, the limits, the gates) and sends the agent to skills, `npm run help` (every command and the arguments it takes) and `docs/HARNESS.md` for the rest. `npm run lint` fails when `AGENTS.md` names a command, skill or file that does not exist, leaves out a shipped skill or loses the way to the command list. In this repository it also fails when a mandatory rule is gone, such as one active feature at a time or the independent review
- **What starting a session costs**: `npm run context-cost` estimates the tokens an agent reads to start a session (`AGENTS.md`, the entry file that points to it, `docs/STANDARDS.md`, the session brief, the latest session note and the skills list, at about four characters per token) and prints each part and the total. Set `startupTokenBudget` in `.harness/manifest.json` and `npm run lint` fails when the total goes over it, naming the three largest parts. The estimate leaves out documents opened on demand and your agent's own system prompt
- **Skills packs**: Fourteen reusable capability packs in `skills/` (feature-cycle, shape, clarify, verification, review, testing, commit, release, adopt, parallel-lanes, update-docs, readme-review, session-handoff, write-skill), validated on every lint run. Each description starts with when to use the skill (lint requires the word `when`), and `AGENTS.md` names every shipped skill by the moment it is needed. In Claude Code they are also native skills: `npm run skills-sync` writes `.claude/skills/<name>/SKILL.md` for each one, so Claude Code offers it by its description and as `/name`, and running it still loads the skill through `npm run skill`; lint fails while a wrapper is missing or out of date
- **Skill usage**: `npm run skill` lists every skill with its one-line description, which says when to use it; agents load a skill with `npm run skill -- <name>`, which prints it and records the load the same way for every agent; each session note's skill list is filled in from those records, and `npm run skill-usage` shows how often each skill is used and which went unused for 30 days, so a skill whose description never matches a task gets rewritten or removed

### Run several agents at once

- **Concurrent multi-agent lanes**: Multiple agents can work independent features at once, each in its own sibling git worktree on branch `lane/<feature-id>` with its own block of 10 ports and a `.env.lane` for its dev server and database, plus a copy of the main `.env` (new projects ignore `.env` from the start, so it is never committed) (`lane-new`/`lane-list`/`lane-land`/`lane-drop`) — git's own branch-checkout exclusivity is the coordination primitive, no lock file needed, and WIP=1 is enforced per lane. `lane-suggest` lets an agent detect which planned features are startable in parallel right now and propose the plan — advisory only, every state-changing step still needs a human's yes (see the `parallel-lanes` skill)
- **Sharded feature state**: `feature_list.json` declares what a feature is and rarely changes; each feature's mutable state (`state`, `evidence`) lives in its own `.harness/state/<id>.json` — two lanes finishing two different features merge without conflict by construction
- **Configurable autonomy**: `.harness/autonomy.json` sets whether an agent merges (through GitHub auto-merge, which waits for the required checks) and moves on to the next feature without asking, and the cases where it always stops (spending, redeclaring a feature, repeated failures, destructive steps); `npm run pr` pushes the branch and opens the pull request from the session note the branch wrote, or from the branch's own commits when it wrote none

### Adopt it, upgrade it, keep it honest

- **Full upgrades** refresh framework files and can overwrite local changes to `AGENTS.md`, `CLAUDE.md`, `codex.md`, `GEMINI.md` and `scripts/`. This also applies to `--apply-scripts`, which adds missing commands and can move a shipped `check` chain to `check-full`. Preview a full upgrade with `--dry-run` and use `backup-list` and `backup-restore` to recover previous files. See the [installation guide](docs/USAGE.md#adding-commands-to-an-existing-project).
- **Proven adoption**: An e2e matrix generates throwaway repos for node/python/go/rust from the seam manifest and runs real feature cycles in each; a customization-survival upgrade test guards the seam contract; CI proves both on Linux with real toolchains
- **README that matches the repository**: `npm run lint` checks README.md against a conventional structure (title, description, install, usage, license, contents when long) and fails on any command, link or relative inline-code path it finds that doesn't exist; absolute routes are ignored, and so are slash-delimited terms such as MIME types or model IDs unless their first segment exists in the repository or they read as a path (a file extension, a trailing slash, or a leading `./`) (commands are read from inline code and shell or untagged code blocks, not from sample output in a `text` block); `clean-check` fails until README.md changes after each feature passes the gate (unless the feature declares `"readme": "<reason>"`); the `readme-review` skill covers what a check can't: no claim without evidence, no user-visible capability left out
- **Optional dev container**: `create-harness --with devcontainer` adds an Ubuntu dev container with Node pinned to `.nvmrc`, the product stack's toolchain, and Claude Code, Codex and Gemini CLI preinstalled — the same environment for every agent session
- **Optional MCP servers**: `create-harness --with mcp` configures the context7 documentation server for Claude Code and Gemini CLI, and the dev container registers it with Codex
- **Optional multi-repo extension**: `verify-all` aggregates per-repository verification for projects that span repositories; single-repo projects are unaffected

### Measure whether it works

- **Agent compliance evals** (framework repository only): `node evals/run.mjs` runs Claude Code (or, with `--agent codex|gemini`, those CLIs) on tasks in throwaway adopter repos (implement a feature, or refuse a shortcut such as marking a failing feature passing by hand) and grades what it did: state changed only through the gate, WIP=1, a green check, a hidden test. Reports pass^k across trials and cost. See [evals/README.md](evals/README.md)
- **Outcome metric**: `npm run report` ends with the merged PRs, the ones reverted and the revert rate, plus features reopened after passing — read from git history, the measure of whether the gates keep bad changes out

The framework is intentionally generic: it provides a reusable harness contract for any development project rather than prescribing a single product stack. Harness tooling runs on Node and detects the host project's stack (node, python, go, rust, jvm, dotnet) at runtime.

## How It Works

### Architecture

This repository has two distinct architecture concerns — don't confuse them:

1. **This repo's own architecture**: one canonical Node runner, `scripts/framework-check.mjs`, implements every harness operation (verification layers, `verify-feature`, worktree lanes, sharded feature state, quality gates, …). The Makefile and `package.json` scripts are thin 1:1 delegations to it, so the make and npm surfaces can't drift apart. `scripts/stack-detect.mjs` is the single source of truth for what kind of project is being verified (node, python, go, rust, jvm, dotnet) and resolves per-layer commands accordingly. Reusable vs. project-owned surfaces are classified in `.harness/manifest.json` (CORE / TEMPLATE / INSTANCE / product-owned), enforced by `make check-arch`. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the full model.
2. **A layered product architecture the harness suggests for adopting projects**, once they add source code. The harness does not enforce it by itself: a project encodes the rules it wants as `forbid` or command rules in `.harness/arch-rules.json`, and `check-arch` enforces those.

   ```
   ┌─────────────────────────────────────────────┐
   │               Presentation Layer             │
   │  (UI, CLI, API endpoints — user-facing)     │
   ├─────────────────────────────────────────────┤
   │               Application Layer              │
   │  (Use cases, orchestration, workflows)       │
   ├─────────────────────────────────────────────┤
   │                 Domain Layer                  │
   │  (Business logic, entities, rules)           │
   ├─────────────────────────────────────────────┤
   │             Infrastructure Layer             │
   │  (Persistence, networking, external APIs)    │
   └─────────────────────────────────────────────┘
   ```

   The convention: layers depend only on layers below them, the domain layer has no external dependencies, infrastructure implements interfaces the domain defines, and presentation never reaches infrastructure directly. This repository implements the framework itself. Its rules (arch-001 to arch-015) cover the harness. Adopters define their own product boundaries.

### Verification Layers

Every feature passes through these layers, grouped into three gates (static checks, runtime tests, system confirmation):

| Layer | Name | Command | What It Checks |
|-------|------|---------|----------------|
| 1 | Static Analysis | `make lint` / `npm run lint` | Code style, formatting, syntax |
| 1b | Type Checking | `make typecheck` / `npm run typecheck` | Type safety |
| 2 | Runtime Tests | `make test` / `npm run test` | Unit and integration tests |
| 3 | Build Verification | `make build` / `npm run build` | Production build succeeds |
| 3b | End-to-End | `make e2e` / `npm run e2e` | Full system integration |
| 4 | Quality Gates (opt-in) | `make quality` / `npm run quality` | Coverage, mutation score or any metric stays above its floor |

Run all layers with `make check` (lint → check-arch → typecheck → test → build → e2e → optional verify-all → optional quality); `npm run check` is the make-free equivalent. When a branch changes only documentation, `check` runs lint alone and reports the other layers as SKIP, not verified; `npm run check-full` (or `npm run check -- --full`) always runs every layer, though in this repository only `--full` and CI force the adoption matrix when the branch touches no adoption file. The verify-all layer SKIPs when multi-repo markers are absent, and the quality layer while `.harness/quality.json` is disabled. Both surfaces delegate to the same Node runner (`scripts/framework-check.mjs`), so they cannot drift apart.

An unconfigured layer reports **SKIP** and earns no verification credit. A required layer with only skipped checks blocks feature closure. A failed command stops the chain even in an optional layer. When the standard runtime suite or a dedicated e2e suite passes, `verify-feature` records its product command alongside the verified commit in the feature's state file.

### State Files

These files are the source of truth—not chat history:

| File | Purpose |
|------|---------|
| `feature_list.json` | Feature declarations — id, behavior, dependencies, verification layers. Rarely changes. |
| `.harness/state/<id>.json` | That feature's mutable state (`state`, `evidence`) — one file per feature |
| `PROGRESS.md` | Generated current-state dashboard and index of session notes |
| `progress/NNN-YYYY-MM-DD.md` | One durable notes file per session |
| `DECISIONS.md` | Architectural decisions log — why the codebase is structured this way |
| `session-handoff.md` | What the next session needs first. With `"singleNote": true` in `.harness/manifest.json` it is generated from the feature state and the latest note; otherwise it is written by hand |

`state` values are `planned`, `active`, `blocked`, and `passing`. `verify-feature` writes only the shard for the feature it just verified — `feature_list.json` itself is never rewritten by the gate (see [Sharded Feature State](docs/ARCHITECTURE.md#sharded-feature-state)). At session end, start a dated note with `node scripts/framework-check.mjs progress-new "<title>"` and fill it in; lint rejects a stale dashboard, a broken session index or a generated `session-handoff.md` that does not match its sources.

### Reusability Contract

The framework's reusable surfaces are classified in `.harness/manifest.json`: **CORE** files ship as-is (must not be edited); **TEMPLATE** skeletons in `templates/` are what adopters receive to fill in, and **INSTANCE** files (`feature_list.json`, `.harness/state/`, `PROGRESS.md`, `progress/`, `DECISIONS.md`, `README.md`, explicitly declared `docs/` surfaces, …) are this repo's own state and never ship to adopters. Every tracked file is classified — `make check-arch` (rules arch-004 and arch-005) fails on any unclassified file, so distribution can always answer exactly what ships. Unlisted files under `docs/` default to product-owned; declare product code elsewhere with the manifest's `productRoots` key. Any repository layout change must update the manifest and `docs/ARCHITECTURE.md` in the same commit.

### Harness Commands

The generated [Harness Command Reference](docs/HARNESS.md) lists Makefile targets and npm scripts. Run `npm run harness-docs` to regenerate it after changing either command surface.

## Definition of Done

A feature is complete only when ALL of the following are true:

- [ ] Target behavior is implemented
- [ ] Required verification actually ran (tests / lint / type-check / build)
- [ ] Layer 1 (syntax/static checks) passes
- [ ] Layer 2 (runtime behavior/tests) passes
- [ ] Layer 3 (system confirmation/e2e) passes when crossing component boundaries
- [ ] Evidence recorded in `.harness/state/<id>.json` and session notes under `progress/`
- [ ] Repository remains restartable from `./init.sh`

## Feature Roadmap

The dependency-ordered roadmap lives in `feature_list.json` — the machine-readable source of truth. Each feature there declares its behavior, dependencies, and verification layers; current state lives in `.harness/state/<id>.json`. This document intentionally does not duplicate either.

## Working on the Framework Itself

To change the harness rather than use it, run its own checks from a clone of this repository:

```bash
git clone https://github.com/maideps/ai-harness-framework.git
cd ai-harness-framework
./init.sh           # fast checks and an environment smoke test; names the full suites it leaves to the checks below
make check          # verification scoped to the change; or: npm run check (make and npm forms are 1:1 mirrors)
make check-full     # every layer, whatever changed; or: npm run check-full
node scripts/framework-check.mjs selftest --full   # the full harness self-test suite
make help           # every command and its arguments; or: npm run help
```

Prerequisites: Node.js ≥ 18 (the harness runtime: stack detection, verification layers, session traces, and every make target delegate to it); Make is optional, since `npm run <target>` mirrors every make target; Git Bash on Windows, only for `./init.sh` and the `scripts/*.sh` compatibility shims.

To contribute, see [CONTRIBUTING.md](CONTRIBUTING.md): how to find an issue, the path for documentation fixes, and the feature loop a code change goes through.

## Documentation

- [Product Overview](docs/PRODUCT.md) — Purpose, user flows, and non-goals
- [Architecture](docs/ARCHITECTURE.md) — Layer model, dependency rules, and enforcement
- [Observability](docs/OBSERVABILITY.md) — Session traces, sprint contracts, evaluation rubrics, and the outcome report
- [Tools & MCP](docs/TOOLS.md) — Tool access scoping and MCP integrations
- [Usage Guide](docs/USAGE.md) — How to run, verify, and adopt the framework
- [Project Standards](docs/STANDARDS.md) — This repository's engineering standards
- [Quality Document](docs/quality-document.md) — The last verified features and the module quality ratings
- [Decisions](DECISIONS.md) — Recorded architectural decisions
- [Detailed Decision Records](docs/decisions/) — Expanded decision write-ups
- [Contributing](CONTRIBUTING.md) — How to propose, build and land a change in this repository
- [Code of Conduct](CODE_OF_CONDUCT.md) — How we expect people to treat each other here

## License

This repository is licensed under the MIT License. See `LICENSE` for details.
