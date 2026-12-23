# Using the Framework

This guide covers running the harness day-to-day and adopting it in a new project.

## Quick Start

```bash
./init.sh        # check prerequisites, detect the project stack, install deps, run verification (one line per step) and the environment smoke test
make check       # full verification: lint → check-arch → typecheck → test → build → e2e → optional verify-all → optional quality
make help        # list all available commands
```

- **Harness runtime**: Node.js ≥ 18. The harness tooling runs on Node regardless of the project's product stack.
- **No make?** Every make target is mirrored 1:1 by an npm script (`npm run check`, `npm run check-arch`, …). Both surfaces delegate to the same Node runner (`scripts/framework-check.mjs`), so they cannot drift apart.

## Stack Detection

`scripts/stack-detect.mjs` is the single source of truth for "what kind of project is this". It detects the runtime from manifest markers — node (`package.json`), python (`pyproject.toml`, `setup.py`, `Pipfile`, or `requirements.txt` when `package.json` declares no dependencies), go (`go.mod`), rust (`Cargo.toml`), jvm (`pom.xml`, or `build.gradle(.kts)`/`settings.gradle(.kts)` for Gradle), dotnet (`.csproj`/`.fsproj`/`.vbproj`/`.sln`/`.slnx`) — and resolves the right command per verification layer (`ruff`, `mypy`, `pytest`, `go vet`/`test`/`build`, `cargo test`/`build`, `mvn test`, `dotnet test`, …). Outside node, the `dev` layer runs `docker compose up` when the project has a Compose file (`compose.yaml`, `compose.yml`, `docker-compose.yaml` or `docker-compose.yml`).

Python layers use `uv run` when `uv.lock` is present, `poetry run` when `poetry.lock` is present, or the project `.venv` interpreter when available. Mypy uses configured `files` from `pyproject.toml`, `mypy.ini`, `.mypy.ini` or `setup.cfg`; otherwise it checks `src/`.

For node projects, the package.json script keys are the layer commands (`scripts.lint`, `scripts.test`, …). A layer that is not configured reports **SKIP** — which does not count as verified. Only **PASS** counts; **FAIL** stops the chain.

## Command Surface

The generated [Harness Command Reference](HARNESS.md) lists Makefile targets and npm scripts. Run `npm run harness-docs` to regenerate it after changing either command surface.

## The Feature Workflow

1. Read `feature_list.json` — the machine-readable source of truth for what each feature is (id, behavior, dependencies, layers). Pick ONE unfinished feature, or add a new one: `npm run add-feature -- <id> <name> [--behavior ..] [--verification ..] [--depends a,b] [--layer label=cmd] [--readme "<reason>"]` configures the declaration; `--readme` gives the reason `README.md` stays as it is when no user sees the change; repeated `--layer` options append custom verification layers to the standard chain. The standard chain is Layer 1 `npm run lint`, Layer 2 `npm run test`, and Layer 3 the rest of your `check` script — for the default scripts, `npm run typecheck && npm run build && npm run e2e && npm run verify-all && npm run quality` — so a gate runs each check once. If `check` is not a plain `&&` chain of `npm run` steps containing both `lint` and `test`, Layer 3 stays `npm run check` (feat-038). A feature nobody has declared yet starts from the idea: `npm run shape -- "<idea>"` lists the features (at most 10), decisions (`DECISIONS.md`, at most 10) and tracked files (at most 20) that match its main words, each with the words it matched, rarest first: an item scores the sum, over its matched words, of log(N/df), where N is the list's item count and df how many of its items contain the word, so a word every item of a list contains counts for nothing and an item with only such words is left out (feat-073); a longer list ends with "… and N more". Then seven questions (what problem and for whom, what done looks like from outside, what is out of scope, what must not change, how it will be verified, what it depends on, whether a user will see it); it changes no file. The agent answers what the repository answers, citing the file, asks the human the rest in one message with the option it would pick, writes the behavior and verification, and adds the feature with `add-feature` only once the human approves the declaration; an architectural choice goes in `DECISIONS.md`, and clarify follows (the `shape` skill, feat-068). Changing a declaration later is the autonomy policy's `redeclare` stop. An optional `featureIdPattern` regular expression in `.harness/manifest.json` restricts accepted IDs.
2. Clarify it, then activate it. `npm run clarify -- <feature-id>` prints the feature's behavior and verification, whether `README.md` must change, six questions (undefined terms, uncovered inputs and edge cases, error cases, files it will touch, whether the verification checks every sentence of the behavior, whether a user sees the change) and the ambiguities it finds mechanically (vague wording such as etc or properly, a verification that names no test or command, a behavior sentence the verification never mentions). Answer each question from the repository, citing the file, or ask the human; write the answers as a JSON list of `{"question", "answer", "source"}` (source: a repository path or `human`; `[]` when nothing was open) and record them with `npm run clarify -- <feature-id> --record <file>`. They are kept in the feature's state shard. An answer that would change what done means is not recorded: edit the feature's `behavior` first (the `clarify` skill, feat-054, D-064). Then `npm run activate -- <feature-id>`: activation refuses a feature with no clarifications recorded, and immediately enforces **WIP=1** (at most one active feature) and **dependency order** (every dependency must already be `passing`), then writes the feature's state shard. A human can activate without clarifying with `--skip-clarify`; the shard records `clarifications: skipped` and the session brief shows it.
3. Implement the feature. Run `npm run check` before every commit.
4. Get the change reviewed by a context that did not write it (feat-066, D-075). Commit the code and docs, then run `npm run review -- <feature-id>`: it prints the brief a reviewer needs — the feature's declared behavior, verification and recorded clarifications, the `review` skill's checklist, and the diff from the merge-base with the default branch (uncommitted changes are listed, not shown) — and the path where the review goes, `.harness/reviews/<feature-id>.md`. Give that output, and nothing from the author's conversation, to a new agent session, a subagent or a person. The review file has a `Reviewer:` line (`fresh session`, `subagent` or `person`, optionally followed by free text after a dash) and a `## Findings` section: the single line `none`, or one list item per finding marked `[open]`; every list item there is a finding, whatever its marker or indent. The author settles each one, marking it `[fixed <commit>]` or `[accepted: <reason>]`; `npm run lint` rejects a review file of any other shape.
5. Verify through the gate — never mark a feature `passing` by hand:
   ```bash
   npm run verify-feature -- <feature-id>
   ```
   The gate refuses a feature whose review file is missing, malformed or has an `[open]` finding (or a `[fixed]` commit that does not exist), naming the file and the open findings; a person may pass it without a review with `--skip-review` (`make verify-feature F=<id> SKIP_REVIEW=1`), which records `review: skipped` in the evidence and in the session brief. It runs the feature's own verification layers, refuses to pass a feature whose dependencies are not `passing`, and records evidence in `.harness/state/<feature-id>.json` — `feature_list.json` itself is never rewritten (feat-011, D-017).
6. The gate writes the trail to `.harness/trails/` itself on a bound pass (feat-034); `npm run vcr` records a full-run trail for work no feature gate covers.
7. End the session: start the note with `node scripts/framework-check.mjs progress-new "<title>"` and fill it in, including "Mistakes caught" (`none`, or each mistake caught this session and the test, lint check or rule it became) (or write `progress/NNN-YYYY-MM-DD.md` yourself and run `node scripts/framework-check.mjs progress-update`), update `session-handoff.md` (or generate it from the note, see [One note per session](#one-note-per-session)), document what the change needs and no more (see [What closing a feature documents](#what-closing-a-feature-documents)), then run `npm run clean-check` and commit.
8. Open a pull request. The shipped CI workflow runs `npm run evidence-check -- --base origin/<base branch>` on it (with full history, `fetch-depth: 0`): every feature that became `passing` on the branch must have evidence bound to a commit that is an ancestor of the merged code, and after that commit the branch may change only harness bookkeeping (`.harness/state/`, `.harness/trails/`, `.harness/reviews/`, `progress/`, `PROGRESS.md`, `session-handoff.md`, `README.md`, `docs/quality-document.md`, and the other files verify-feature already treats as bookkeeping). Otherwise it fails, naming the feature, its evidence commit and each file changed after it: rerun `npm run verify-feature -- <feature-id>`. A feature that passed with a review also needs its `.harness/reviews/<feature-id>.md` committed, with no open finding (feat-066). Commits that reach the branch by merging the base in are not counted, but an edit made inside a merge commit (a conflict resolution, or changes added to `merge --no-commit`) is (git 2.36+). Run it locally the same way; without `--base` it compares with `origin/HEAD`, `origin/master`, `origin/main`, `master` or `main`, the first that exists (feat-055, D-065).

## Testing Your Product

The harness runs your tests and makes their results count (SKIP is never PASS; evidence names the commit that passed), but ships no tests for your product. The `testing` skill has the full workflow; in short:

- **Each kind of test in its layer**, your tools chained after the harness command: linter and type checker in `lint`/`typecheck`; fast, deterministic unit and integration tests in `test`; real end-to-end tests in `e2e` (it reports SKIP, and is not verified, until you wire it). For example `"test": "node scripts/framework-check.mjs test && vitest run"`, or `pytest`, `go test ./...`, `cargo test`.
- **Each feature proves its declared behavior**: write the behavior as a checkable statement, write its acceptance test first, and declare it as the feature's own layer (`npm run add-feature -- <id> <name> --behavior "..." --layer "Cart tests=vitest run src/cart"`). Bugs start with a failing test. A test that contradicts the declared behavior is fixed in the same commit, never the other way round (feat-035).
- **A fast gate**: keep `npm run check` under about two minutes, an agent's default command timeout; move slow suites to `e2e` or a scheduled CI job; treat flaky tests as bugs.
- **Judge the tests, not only the result**: a coverage floor from `.harness/quality.json`, a mutation score for critical modules, review that each test checks the declared behavior, and human-owned acceptance tests for the features that matter most.

## Visual Evidence

A layer can pass while a page is visibly wrong: overlapping buttons, unreadable text, an empty list where data should be. When a feature has output a test cannot fully assert, have its end-to-end tests take screenshots and declare them as the layer's `captures` (feat-044). `verify-feature` then keeps the ones written during that run, copies them into `.harness/logs/<feature>/captures/` and records their hashes in the evidence; a layer that declares captures and writes none fails.

**Playwright example.** Take a screenshot at each step that matters, into a folder git ignores:

```ts
// tests/e2e/cart.spec.ts
test("cart shows the discounted total", async ({ page }) => {
  await page.goto("/cart");
  await page.screenshot({ path: "test-results/shots/cart-empty.png" });
  await page.getByRole("button", { name: "Add item" }).click();
  await page.screenshot({ path: "test-results/shots/cart-discount.png", fullPage: true });
});
```

```js
// playwright.config.js: video is optional and only for people; agents cannot watch it
export default { outputDir: "test-results", use: { video: "retain-on-failure" } };
```

Add `test-results/` to `.gitignore`, then declare the captures on the feature's layer in `feature_list.json`:

```json
{ "label": "Layer 3: E2E", "cmd": "npm run e2e", "repair": "Fix the failing flow and rerun npm run e2e.", "captures": ["test-results/shots/**/*.png"] }
```

**When to look.** Twice, and the skills (`verification`, `review`, `testing`) say so:

- While developing, after `npm run e2e` and before committing: open each new screenshot and compare it with the declared behavior. Fixing it now is cheap; `verify-feature` refuses uncommitted code, so a defect first seen at the gate costs another commit.
- At the gate: open the copies `verify-feature` prints before reporting the feature done, and name them in the session note's "Verification run". A capture that contradicts the behavior means the feature is not done, whatever the layers say.

**Screenshots for agents, video for people.** Agents read images but cannot watch video, so a flow an agent must check needs a screenshot at each step; a recording only helps a human reviewer.

**CLI and API projects.** The layer log `verify-feature` already keeps (`.harness/logs/<feature>/<NN>-<label>.log`) is the evidence of what the command printed. For a terminal interface, a layer can record a [VHS](https://github.com/charmbracelet/vhs) tape that writes a screenshot (`Screenshot out/menu.png`) and declare `"captures": ["out/*.png"]`; this repository's own README demo is recorded with VHS (`docs/demo/demo.tape`).

## Property-based and Formal Checks

Example tests check the cases someone thought of. Two stronger kinds of check fit into the same layers; the harness ships neither, and most features need neither (feat-047, D-058).

**Property-based tests** state a rule that must hold for every input, and the tool generates hundreds of inputs, shrinking any failure to the smallest one. They are ordinary tests: they run in the `test` layer, or in the feature's own layer, like any other.

| Stack | Tool |
|---|---|
| JavaScript, TypeScript | fast-check |
| Python | Hypothesis |
| Rust | proptest, quickcheck |
| JVM | jqwik |

For a feature whose declared behavior is "`cartTotal()` applies a 10% discount above $100 and never returns less than $0":

```js
// cart.property.test.mjs (node --test, fast-check)
import test from "node:test";
import fc from "fast-check";
import { cartTotal } from "./cart.mjs";

test("the discount applies above $100 and the total is never negative", () => {
  fc.assert(fc.property(fc.array(fc.integer({ min: 0, max: 50_000 })), (cents) => {
    const subtotal = cents.reduce((sum, c) => sum + c, 0);
    const total = cartTotal(cents);
    return total >= 0 && total === (subtotal > 10_000 ? Math.round(subtotal * 0.9) : subtotal);
  }));
});
```

Reach for them when the input space is large and the rule is easy to state: parsers and serializers (decode of encode is the identity), money and date arithmetic, sorting and merging, anything with an invariant.

**Model checking and proofs** check a design, not samples: every reachable state of a model (TLA+ with the TLC checker or Apalache), or a machine-checked proof (Lean). They fit state machines, concurrency, retries and distributed protocols, where a bug needs a rare interleaving that tests almost never produce.

- Run them as a feature's own layer, because the result is pass or fail. A quality gate in `.harness/quality.json` is for a number (coverage, a score), not a verdict.
- The check must exit non-zero when it finds a violation, or the layer passes whatever it finds; check your tool version's exit codes before trusting a PASS.

```json
{ "label": "Model check: order workflow", "cmd": "java -cp tools/tla2tools.jar tlc2.TLC -workers auto -config specs/Orders.cfg specs/Orders.tla", "repair": "Read the counterexample trace TLC printed; fix the design or the spec, then rerun." }
```

```json
{ "label": "Proofs: rounding lemmas", "cmd": "lake build", "repair": "Fix the proof or the definition Lean rejected, then rerun lake build." }
```

Weigh the cost first. TLA+ needs Java and a model written by hand; the model describes the design, not the code, so it can drift from the code unless someone owns keeping them in step. Lean proofs take expertise and time, and pay off for small, critical algorithms. Model checks can also be slow: keep the model the gate checks small enough that `verify-feature` stays quick, and run the full state space in a scheduled CI job.

## The README Contract

README.md describes the app being built, and says nothing more and nothing less than the repository does (feat-051, feat-052). Three things keep it that way:

- **`npm run lint` checks it mechanically**, in every project that uses the harness:
  - a conventional structure, based on the Standard Readme convention: one `#` title, a short description right after it, an install section (Install, Installation, Getting Started, Quick Start or Setup), a usage section (Usage, Examples, How to Use, How It Works or What It Does), a License section, and a Table of Contents section once the README passes 100 lines;
  - nothing the repository doesn't have: every `npm run` / `pnpm run` / `yarn run` script and `make` target in its inline code and in its shell code blocks, every relative link and every relative path in its inline code must exist. Absolute routes such as `/health/live` are ignored, as are slash-delimited terms such as `application/json` or provider model IDs — unless their first segment exists in the repository, or they read as a path anyway: a file extension, a trailing slash, or a leading `./` or `../`. A typo in a root directory (`scirpts/x.mjs`) or a renamed one is therefore still reported. A fenced block counts as shell when its info string is `bash`, `sh`, `shell`, `zsh`, `console`, `shell-session`, `powershell`, `ps1`, `pwsh`, `cmd` or `bat`, or when it has none; a block tagged `text`, `json`, `yaml` or any other language is sample output or source and is not read as commands (feat-053). Shell comments, HTML comments, external links and placeholders (`<id>`, `*`, `{…}`, `NNN`, `YYYY`) are skipped.

  Each problem is reported with its line, for example `README.md:42: "npm run deploy" names a script package.json does not define`.
- **`npm run clean-check` requires an update after each feature passes the gate**, unless the feature declares `"readme": "<reason>"` because its users see no change. That reason never covers a new command (feat-082).
- **The `readme-review` skill covers what a check can't:** every claim needs evidence in the code, a test or a passing feature (no "works with" for a platform that is only partly supported, no "enforces" where the code only lets you); every capability users can see appears in the README or a document it links; it is written about the app, in the present tense.

## What Closing a Feature Documents

A change asks only for the documentation it needs (feat-082, D-085). `npm run clean-check` checks that `README.md` changed, that each new command is named and that each feature is listed. Whether the text is right, and the ratings, are for you and the review:

| The change | What you write |
|---|---|
| A user sees it | `README.md`, in the feature's commit or after it |
| No user sees it | Nothing in `README.md`: the declaration says why, with `npm run add-feature -- <id> <name> --readme "<reason>"`, approved with the rest of it |
| It adds an npm script or a Make target | Its name, with what it does and when to use it, in `README.md` or a document under `docs/`, whatever the `readme` reason. Write it in the feature's commit: after the gate, `evidence-check` accepts only a change to `README.md` |
| It passed the gate | Nothing in `docs/quality-document.md` when that document has the generated list below; otherwise a line that names the feature, and ratings for the modules it touched |

**New commands.** They are the npm scripts and Make targets that did not exist in the commit that added the previous session note, npm hooks and commands added by `harness-upgrade` included. A document names one when it shows `npm run <name>` anywhere, or `make <name>` as code; the name alone is not enough, because it may be a file or a tool. A target with a dot or a slash counts as a command when `.PHONY` lists it, and one named through a variable is not read. `docs/HARNESS.md` does not count, because it lists every command by itself. On the first session note, or when git does not have the previous one's commit, clean-check says the commands were not checked.

**The generated list.** `docs/quality-document.md` can list the last ten features that passed the gate by itself: commit, date, result per layer, SKIPs and review findings. Two marks, each on its own line, say where:

```text
<!-- BEGIN GENERATED VERIFIED FEATURES -->
<!-- END GENERATED VERIFIED FEATURES -->
```

`verify-feature` and `node scripts/framework-check.mjs progress-update` write between them from `.harness/state/` and `.harness/reviews/`, and never touch the text around them. `npm run lint` fails when the list was edited by hand or is out of date. A new project's document has the marks. `harness-upgrade` never edits yours: to turn the list on, add the two marks and run `progress-update`; to turn it off, delete them and what is between them, and clean-check asks for a line per feature again.

**Ratings.** With the list, rating the modules and scoring `templates/evaluator-rubric.md` belong to a periodic review, not to each feature. `npm run sweep` says how many features passed since the ratings table (the one whose first column is `Module`) last changed, or that it cannot tell, for example in a shallow clone.

## Session Lifecycle

Every session starts with `./init.sh`. It runs the project's checks (`npm run check` in a Node project) and then the harness's environment smoke test, and prints one line per step with its result, its duration and the path of a log under `.harness/logs/init/` that holds the full output. Under that line come every `[SKIP]` and `[WARN]` line the step printed, so what was not verified stays visible (a test your own runner skips in its own format shows only in the log); a failing step also prints the last 40 lines of its output and stops the start (feat-076). A document still unchanged from its template only warns there, while `npm run check` and `npm run check-arch` fail on it.

`./init.sh` ends with a short brief (`node scripts/framework-check.mjs brief` prints the same on demand): branch and uncommitted changes, feature counts, the active feature with its behavior and layer commands, the planned features that can start now and those waiting on dependencies, blocked features, stale evidence, the latest session note's known risk and next step (nested bullets included), and how old `session-handoff.md` is. When a hand-written `session-handoff.md` is older than the latest note, the brief says to ignore it and names the note to follow; it compares commits, so two sessions on one day are told apart (feat-081). It is a few hundred bytes, so a session doesn't need to read all of `feature_list.json`; open it for the features the brief names (feat-037).

At every session start, read `docs/STANDARDS.md`. Open `docs/ARCHITECTURE.md` before changing repository structure, module boundaries or architecture rules. Read `docs/PRODUCT.md` before changing user-visible behavior or when requirements are unclear. Open the README after a feature passes the gate if it needs updating.

`npm run context-cost` (`make context-cost`) estimates the cost of six startup reads (feat-069, feat-077). It counts `AGENTS.md`, the largest entry file that points to it (among `CLAUDE.md`, `GEMINI.md` and `codex.md`, excluding copies), `docs/STANDARDS.md` (zero when missing), the offline session brief, the latest note in `progress/` and the skills list printed by `npm run skill`. The brief excludes the network lookup for an open pull request. Each part counts LF line endings and rounds up at four characters per token. The total leaves out documents opened on demand, entries in `feature_list.json` and the agent's system prompt. Tokenizers differ, so leave room for the brief and latest note to vary.

To cap the estimate, set `"startupTokenBudget": <tokens>` in `.harness/manifest.json`. When the total exceeds the budget, `npm run lint` fails and names the three largest parts. Without the key there is no check. `create-harness` does not copy the framework's budget into a new project, and `harness-upgrade` keeps yours.

```bash
npm run session-start   # record start time, git state, active feature
# … work …
npm run session-end     # merge end state, files modified, decisions, verification into the trace
```

Traces are JSON files in `.harness/traces/`. They are runtime records, not evidence — keep durable session notes in `progress/`, decisions in `DECISIONS.md`, and feature state in `.harness/state/`. `PROGRESS.md` is a generated dashboard/index.

### One note per session

A session can be closed with one hand-written file (feat-081, D-084). Set `"singleNote": true` in `.harness/manifest.json` and:

- `progress-new "<title>"` fills in what the repository already knows, between two marks in the note: the features worked on, the last gate attempt (commit, result per layer, SKIPs, review), the commits, files and decisions since the commit that added the previous note, and the skills loaded. It asks for four fields: Mistakes caught, Decisions not in `DECISIONS.md`, Known risk, Next best step. What git cannot tell it says as `unknown`.
- `node scripts/framework-check.mjs progress-update` refreshes those facts until the note is committed, never touches the text you wrote, and generates `session-handoff.md` from the feature state and the note with the highest number. Run it last, when the note, `DECISIONS.md` and the code are as you will commit them; `activate` and `verify-feature` run it too. Once committed, a note keeps its facts, also through a merge conflict or a new number: later work goes in a new note.
- `npm run lint` fails when `session-handoff.md` differs from its sources. It reads tracked files only, so it gives the same answer in a shallow clone and after a merge.
- `npm run clean-check` fails while one of the four fields of the latest note is blank (`none` is an answer, except for the next step), and when no note names the last feature that passed the gate. An earlier note that already names it, because it was active or the next step, satisfies the check, so it does not catch every session that wrote no note.

A failed `verify-feature` changes no state. With or without the setting, it leaves its result in `.harness/logs/<id>/last-failure.json`, which git ignores; the note's facts read it from there.

Before you turn it on, commit `session-handoff.md`: `progress-update` replaces a hand-written one only when git holds that exact text, and prints the command that shows it again. Otherwise it stops and writes nothing. To go back, remove the key and restore the file: `git restore --source=<commit> -- session-handoff.md`. Notes in either format stay valid both ways, and none is rewritten.

Without the key, closing a session works as before. `create-harness` does not copy it into a new project and `harness-upgrade` does not add it.

## Skills

Reusable capability packs live in `skills/` — one folder per skill with a `SKILL.md` (frontmatter `name`/`description`, `When to Use`, workflow, quick-reference checklist). The lint layer validates every skill's structure, and every skill's `description` must contain the word `when`: an agent decides whether to open a skill from that one line, so it starts with when the skill applies, in the words a task usually arrives in ("Use before calling a feature done, when ..."). `npm run skill` prints every description, and Claude Code lists them natively, so AGENTS.md only names the skills: lint checks that its `## Skills` section names each shipped one in backticks (the manifest's `shippedSkills`), in any list or table, and lists no name without a skill folder (feat-080, D-083).

Shipped skills: `feature-cycle` (one feature at a time), `verification` (honest gate runs), `session-handoff` (durable session ends), `adopt` (bootstrapping the harness), `parallel-lanes` (agent-proposed, human-approved parallel lanes), `release` (final pre-release pass), `commit` (focused commits), `review` (a fresh-context review before the gate), `testing` (tests per layer, acceptance tests first, visual and property-based checks), `update-docs` (docs-drift cleanup), `readme-review` (README contrasted with the repository), `write-skill` (the meta-skill for authoring new ones).

Project skills may be added under `skills/` — see the `write-skill` skill for the format.

Load a skill with `npm run skill -- <name>` (`make skill NAME=<name>`; with no name it lists every skill and its description). It prints the skill's `SKILL.md` unchanged and appends a line to `.harness/logs/skill-usage.jsonl` (time, skill, branch, active feature), a local log git ignores. Every agent that can run the harness can run a command, so this works the same whichever agent you use (feat-060, D-070).

In Claude Code the skills are also native skills: `npm run skills-sync` (`make skills-sync`) writes `.claude/skills/<name>/SKILL.md` for every skill, with its name and description and a body that runs `npm run skill -- <name>`, so Claude Code offers each one by its description and as `/name` while the load is still recorded. `create-harness` writes these wrappers for a new project and `harness-upgrade` refreshes those for shipped skills. After adding a project skill or changing a description, run `skills-sync`: `npm run lint` fails while a wrapper is missing, stale or extra, naming the file. `.claude/skills` entries you write yourself are left alone (feat-071, D-078).

Each session note says which skills that session loaded: `- Skills used: verification, commit`, or `none`. `progress-new` fills the line in from the skills loaded with `npm run skill` since the previous note (add any read another way), `npm run clean-check` warns when the latest note leaves out a recorded one, and `npm run lint` rejects a name that is not a skill folder under `skills/`. `npm run skill-usage` (`make skill-usage DAYS=<n>`) reads every note and prints, for each skill, how many sessions used it and when it was last used, then lists the skills not used in the last 30 days (`-- --days <n>` to change). An agent only sees each skill's one-line description and opens the skill when the description matches the task in front of it, so a skill nobody opens for a month usually has a description that says what the skill does rather than when it is needed: rewrite the description, or remove the skill. Notes written before the line existed are skipped and counted separately. `npm run report` ends with the same table (feat-059, D-069).

## Worktree Lanes

Multiple agents can work on independent features at the same time, each in its own sibling git worktree:

```bash
npm run lane-new -- feat-020    # sibling worktree ../<repo>-lane-feat-020 on branch lane/feat-020,
                                 # feature marked active in .harness/state/feat-020.json (uncommitted)
npm run lane-list               # every local lane/* branch: feature, state, worktree path
npm run lane-land -- feat-020   # from the branch to merge into: refuses unless the lane's
                                 # feature is passing, then merges, removes the worktree, deletes the branch
npm run lane-drop -- feat-020   # abandon the lane's worktree without merging (branch kept)
npm run lane-suggest            # advisory: which planned features are startable in parallel right now
                                 # (creates nothing — see the `parallel-lanes` skill for the propose/approve flow)
```

A git branch can only be checked out in one worktree at a time, so branch-checkout exclusivity is the coordination primitive — no lock file or lease. WIP=1 applies per lane: a `lane/<feature-id>` branch may only activate the feature it is named for (`arch-002` enforces this). Feature state is sharded — one file per feature under `.harness/state/<id>.json` (feat-011, D-017) — so two lanes landing two different features touch two different files and merge conflict-free by construction; `feature_list.json` itself only changes when features are declared, so lane landings rarely touch it at all.

Each lane also gets its own ports and environment, so two lanes can run their dev servers and databases at once (feat-057, D-067). `lane-new` reserves a block of 10 ports in a registry in the repository's common git directory (`harness-lane-ports.json`, shared by every worktree, never committed, written whole under a lock so lanes created at once never share a block) and writes `.env.lane` at the lane root:

```text
HARNESS_LANE=feat-020
HARNESS_PORT_BASE=4110      # this lane owns 4110-4119
HARNESS_DB_SUFFIX=_feat_020
```

Blocks start at 4100, or at `lanePortBase` in `.harness/manifest.json` (an integer from 1024 to 65526), and never overlap. `lane-list` shows each lane's block; `lane-land` and `lane-drop` release it, and the next `lane-new` reclaims any block whose lane branch was deleted by hand. `.env.lane` is ignored in every worktree through git's shared `info/exclude` file, so your `.gitignore` is never edited. Have your dev server and database read the variables, for example `PORT=${HARNESS_PORT_BASE:-3000}` and a database name ending in `${HARNESS_DB_SUFFIX}`; how they are read is up to your stack. New projects ignore `.env` and `.env.*` (except `.env.example`) from the start, so secrets are never tracked and lanes can copy them; for an older project, `harness-upgrade` prints the lines to add to `.gitignore` (feat-061). If the main checkout has a `.env` that git ignores, `lane-new` copies it into the new lane once; a `.env` git does not ignore is not copied (it would be an untracked file a lane commit could pick up), and `lane-new` says so.

## Sharded Feature State

`feature_list.json` declares what each feature is (id, name, behavior, verification, dependencies, layers) and rarely changes. Each feature's mutable state — `state` and `evidence` — lives in its own file, `.harness/state/<feature-id>.json`:

```json
{
  "state": "passing",
  "evidence": "All verification layers passed via node scripts/framework-check.mjs verify-feature at 2026-09-09T00:00:00.000Z"
}
```

A missing shard means "planned, no evidence yet" — you don't need to create one until you activate a feature. `npm run verify-feature -- <id>` writes only that feature's shard; it never rewrites `feature_list.json`. `npm run typecheck` (Layer 1b) rejects any `state`/`status`/`evidence` key found inline in `feature_list.json` — that data belongs in the shard now.

**Evidence is tied to a commit (feat-030).** `verify-feature` refuses to run while code is uncommitted, so the commit its evidence names is the code that passed. Commit the feature (after `npm run check`), then run the gate, then commit the shard it wrote with your session notes. Harness bookkeeping never blocks it: `.harness/state/`, `.harness/logs/`, `.harness/traces/`, `.harness/trails/`, `.harness/reviews/`, `progress/`, `PROGRESS.md`, `claude-progress.md` and `session-handoff.md`. A layer that leaves new files behind (an unignored coverage report, a formatter rewrite) fails the gate too: add the output to `.gitignore` or commit it. `npm run verify-feature -- <id> --allow-dirty` (or `make verify-feature F="<id> --allow-dirty"`) records evidence anyway, marked `"bound": false`; outside a git repository evidence is always unbound. The evidence also stores `checksHash`, a fingerprint of the feature's layers (label, command, `required`; not the repair hint). If you change a passing feature's layers, `npm run typecheck` warns and features that depend on it can't pass until you re-run its gate. Evidence recorded before feat-030 has no `checksHash` and is never reported stale.

**Captures (feat-044).** A layer can name the screenshots, videos or other files its command writes, as globs relative to the project root: `{ "label": "Layer 3: E2E", "cmd": "npx playwright test", "repair": "...", "captures": ["test-results/**/*.png"] }`. After that layer passes, `verify-feature` takes only the matching files written during this run (an older file is never evidence), copies them to `.harness/logs/<feature>/captures/<NN>-<label>/`, records each in the layer's evidence with its path, `sha256` and size, and prints the copies with the instruction to open each one and compare it to the declared behavior. A layer that declares captures but writes none fails the gate. The folder the captures are written to must be gitignored; if it is not, the gate's uncommitted-changes failure names it. Declaring captures changes the layer's `checksHash`; layers without captures keep theirs.

Upgrading a repository from the older inline-state schema (or hand-migrating one): `npm run migrate-feature-state` moves every feature's inline `state`/`status`/`evidence` into its shard and strips those keys from `feature_list.json`. It's idempotent — a feature that already has a shard is left alone, and running it again on an already-migrated repo reports nothing to do.

## Multi-repo Extension (optional)

It is **opt-in**: `create-harness` never places it unasked, so a plain single-repo adopter never acquires `contracts/`, `tasks/`, `repositories/`, or `scripts/verify-all` just from adopting the harness.

Projects that span multiple repositories can activate the multi-repo component:

1. Activate it: `node scripts/create-harness.mjs <dir> --with multi-repo` places the `templates/multi-repo/*` skeletons (`scripts/verify-all`, `scripts/verify-all.mjs`, `contracts/`, `tasks/`, `repositories/`) at their declared destinations. Safe to rerun later against an already-adopted repository — existing files are never overwritten, so only what's still missing gets added.
2. Give every subrepository a `scripts/verify`, `scripts/verify.mjs`, or `scripts/verify.cjs` that exits non-zero on failure.
3. Run the root gate: `npm run verify-all` (or `make verify-all`) — it runs every repository's verify script and aggregates the results. `make check` includes this optional layer.

Single-repo projects never need the component: `check` passes without it, and `verify-all` reports `[SKIP] Multi-repo component not activated` when its files are absent. Once activated but still only holding the untouched `example` scaffold (no real repositories added yet), `verify-all` honestly reports `[SKIP] verify-all ran but nothing was verified yet` rather than a silent pass — it only reports success once at least one real repository's verify script actually runs and passes. Repositories without any supported verify script are SKIPped, not passed.

## Autonomy

`.harness/autonomy.json` sets how far an agent goes without asking (feat-065, D-074):

```json
{
  "merge": "ask",
  "continue": "ask",
  "stopFor": ["spend", "redeclare", "gate-fails-twice", "ci-fails-twice", "destructive"],
  "freshSessionPerFeature": true
}
```

- **`merge`**: `ask` (the shipped default) or `auto`. `npm run pr` (`make pr`) pushes the current branch (never the default branch), opens its pull request through the GitHub CLI, or reuses the open one (found by its head branch). The title and body come from the latest session note when the branch added or changed it since its merge-base with the default branch; otherwise the title is the subject of the branch's oldest non-merge commit and the body lists every non-merge commit's subject, oldest first (feat-074). With `auto` it then runs `gh pr merge <pull request URL> --auto --merge`: GitHub merges the pull request only once the base branch's required checks pass, so a red or unfinished CI never merges. That needs branch protection with required checks on the base branch (Settings → Branches) and auto-merge allowed in the repository settings; when GitHub refuses, `npm run pr` says why and leaves the pull request open. Without the GitHub CLI it pushes and says so. `GH_BIN` points at another `gh`.
- **`continue`**: `ask` (default) or `next-feature`: after `npm run pr`, the agent starts the next unblocked planned feature, stacked on the branch it just opened. `npm run pr` prints which one applies, whatever `merge` is, and ends with the prompt that starts the next feature's session (for a person, with `ask`).
- **`freshSessionPerFeature`**: `true` (the shipped default, and what an older policy without the key gets) or `false`. A long conversation degrades an agent's attention, so with `true` each feature starts from a fresh context: after `npm run pr` the agent ends its conversation and starts the next feature in a new session (or a new chat) with the printed prompt, instead of continuing in the same one. `npm run next` (`make next`) prints the next unblocked planned feature (planned, every dependency passing with evidence that is not stale) and that prompt: work only on that feature, read `AGENTS.md`, run `./init.sh` and read the session brief, branch from the current branch. With a feature still active it says to finish it first; with nothing that can start it lists what the planned features wait on, or says the plan is done. On a branch whose pull request is already open, the session brief says so (through `gh`; nothing is printed without it), so a session started on finished work notices.
- **`run-plan`**: an agent that cannot start a session itself stops after `npm run pr`, and a person pastes the next prompt. `npm run run-plan -- --max <n> [--budget-usd <x>]` (`make run-plan MAX=<n> [BUDGET=<x>]`) starts the sessions itself: it takes the prompt `npm run next` prints and runs Claude Code headless in this checkout with it (`claude -p <prompt>`), writes the session's transcript (`--output-format stream-json`, every tool call and permission denial) to `.harness/logs/run-plan/<id>-<UTC time>.log`, then asks `npm run next` again, printing one line per session (feature, exit code, duration, log). It stops, saying why, after `n` sessions; when `npm run next` prints no prompt (the plan is done, a feature is still active, or every feature waits on dependencies); when a session exits non-zero; or when the same feature is offered twice in a row, so its session did not finish it. The last session's result is checked before the `n` limit, so a session that leaves its feature active or unfinished is reported even when it was the last one allowed. It exits 0 after `n` sessions, when the plan is done or when every feature waits, and 1 otherwise: a non-zero session, a feature offered again or left active, a binary that cannot be started, or a refusal to start (no or invalid `--max`, an invalid `--budget-usd`, an unknown argument, or a feature already active). Permissions: no prompts, since nobody is there to answer them. `--permission-mode dontAsk` denies every tool except a fixed allow-list: reading and editing files (Read, Edit, Write, Glob, Grep), subagents (Agent, for the fresh-context review), skills (Skill), `npm run *`, `node scripts/framework-check.mjs *`, `./init.sh`, and the local git verbs a feature cycle uses (status, diff, log, show, add, commit, checkout -b, switch -c, rev-parse). `npm run pr` pushes and opens the pull request, so the session itself gets no `git push`, `git branch` (it also deletes branches), `gh`, network or install rule; it can still run whatever your npm scripts run, and a command piped into another tool (`npm run check | tail`) is denied. Each session runs with `HARNESS_RUN_PLAN=1`, and `run-plan` refuses to start under it, so a session cannot start a nested run. Cost: every session spends tokens, a whole feature cycle each. `--max` is required and is your approval of that many sessions; `--budget-usd <x>` passes `--max-budget-usd <x>` to every session, so it caps each session, not the run (at most `n` × `x` in all). An agent never starts `run-plan` (AGENTS.md). `CLAUDE_BIN` points at another binary; on Windows, where an npm-installed `claude` is a `.cmd` shim Node cannot start, point it at `claude.exe`.
- **`stopFor`**: the cases where the agent always stops and asks: spending money or tokens, redeclaring a feature, the same gate or CI failure twice, destructive steps. `spend` and `destructive` can't be removed; `npm run lint` rejects a policy without them, or with unknown keys or values.

The file is yours: `create-harness` and `harness-upgrade` place the safe default only when it is missing. The session brief prints the policy in effect.

## Git Hooks (opt-in)

`npm run hooks-install` (or `make hooks-install`) makes git run the fast static checks, `npm run lint` and then `npm run check-arch`, before every commit, and block the commit when either fails, naming the failed step and how to rerun it. Because it is a git hook, it applies to every agent (Claude Code, Codex, Gemini) and every human committing in that clone.

- **Fast on purpose.** It never runs the full `npm run check`; tests, build and e2e stay the step you run before committing.
- **Local and opt-in.** It sets `core.hooksPath` to `scripts/hooks` in this clone's git config only. Nothing installs it automatically, and each clone opts in on its own. `npm run hooks-uninstall` restores git's default hooks folder.
- **Never replaces your hooks.** If `core.hooksPath` already points elsewhere, or the default hooks folder holds hooks of your own, `hooks-install` stops and prints the line to add to your own pre-commit hook instead: `"scripts/hooks/pre-commit" || exit 1`.
- **Upgrades include it.** The hook lives in `scripts/hooks/`, so `harness-upgrade` refreshes it with the other CORE scripts.
- It checks the working tree, not only the staged changes, so an unstaged violation also blocks the commit.
- **Pushes to the default branch are refused.** The same install adds a pre-push hook: a push whose target is the remote's default branch (the branch its `HEAD` names; `master` and `main` when the remote has none) is refused, naming the branch and saying to push a feature branch and open a pull request. Run that one push with `HARNESS_ALLOW_DEFAULT_PUSH=1` to let it through; the hook says it did (feat-058, D-068).
- **Commit-message rules, off until you enable them.** It also adds a commit-msg hook that applies `.harness/commit-rules.json`: `subjectPattern` (a regular expression the first line must match), `maxSubjectLength`, and `forbid` (patterns no line may contain). A refused commit names each rule it broke and the line. Messages git writes for merges and reverts always pass, and the diff `git commit -v` appends below its scissors line is not part of the message. The file ships with `"enabled": false` and a conventional-commits `subjectPattern` to start from; `npm run lint` rejects a malformed file.

## Quality Gates (opt-in)

`make quality` / `npm run quality` runs the metric gates declared in `.harness/quality.json`, and `make check` runs it last. Every adopter gets that file with the gates **disabled**, so the layer reports `[SKIP] Quality gates are disabled` until the project has tests worth measuring. To turn them on:

```json
{
  "enabled": true,
  "gates": [
    { "name": "coverage", "min": 80 },
    { "name": "mutation", "enabled": false, "min": 80 }
  ]
}
```

Each gate runs one command, reads one number from it, and fails when the number is below `min`. A disabled gate, or one whose tool is not installed, reports SKIP. A SKIP is never a PASS: a feature layer that runs `npm run quality` and only gets SKIPs fails `verify-feature` (D-029).

**Coverage presets.** A gate named `coverage` with no `cmd` uses the detected stack's preset:

| Stack | Command | Number read |
|---|---|---|
| node | your `coverage` script in `package.json` (c8, vitest, jest, `node --experimental-test-coverage`) | the `All files \| <n>` row |
| python | `pytest --cov=src` (or `--cov=.`) through the same `uv run`, `poetry run` or `.venv` runner as the test layer, needs `pytest-cov` there | `totals.percent_covered` in the JSON report |
| go | `go test -coverprofile` + `go tool cover -func` | the `total: (statements)` line |
| rust | `cargo llvm-cov --json --summary-only`, needs `cargo-llvm-cov` | `data.0.totals.lines.percent` |

JVM and .NET have no preset: declare the command yourself.

**Your own command.** Any gate can declare `cmd`, and then must declare where its number comes from:

- `"metric": { "pattern": "<regex>" }` reads the last match in the output (case-insensitive). Capture group 1 is the value; named groups `num` and `den` give `100 × num / den` for tools that print counts instead of a score.
- `"metric": { "file": "<json report>", "path": "a.b.0.c" }` reads a field of a JSON report (numeric segments index arrays; `"87.5%"` strings are accepted).
- `"exitCodes": [0, 2]` accepts exit codes other than 0, for tools that exit non-zero on their own verdict.
- `"probe": "<command>"` runs first; when it exits non-zero the gate reports SKIP instead of running. Use it for tools that only work on some platforms or versions (mutmut needs Linux, macOS or WSL; this repository probes for Node 22+ before measuring its own coverage).

Mutation testing has no preset because each stack's tool reports differently. Starting points (check them against your tool's version):

| Tool | `cmd` | `metric` |
|---|---|---|
| Stryker (JS/TS), Stryker.NET | `npx stryker run` / `dotnet stryker` | `{ "pattern": "all files\s*\|\s*([\d.]+)" }` |
| PIT (JVM) | `mvn -q org.pitest:pitest-maven:mutationCoverage` | `{ "pattern": "Killed \d+ \((\d+)%\)" }` |
| mutmut 3 (Linux, macOS, WSL) | `mutmut run && mutmut export-cicd-stats && mutmut badge --output .harness/quality/mutation.json` | `{ "file": ".harness/quality/mutation.json", "path": "message" }` |
| cargo-mutants | `cargo mutants` with `"exitCodes": [0, 2]` | `{ "pattern": "(?<den>\d+) mutants tested.*?(?<num>\d+) caught" }` |

A gate is any number with a floor, so the same mechanism fits an LLM eval score (`{ "name": "eval-accuracy", "cmd": "python -m evals.run", "metric": { "file": "evals/results/latest.json", "path": "accuracy" }, "min": 0.8 }`).

Reports go to `.harness/quality/`, a folder that ignores itself. `npm run lint` fails on a malformed `.harness/quality.json` even while it is disabled. To make a metric part of a feature's evidence, add `{ "label": "Layer 4: Quality gates", "cmd": "npm run quality" }` to its layers. After `harness-upgrade`, an existing adopter gets the disabled file, and the upgrade prints the `quality` npm script and make target to add: `Makefile` and `package.json` are adopter-owned, so add both, then append `quality` to the `check` target and `&& npm run quality` to the `check` script, and run `npm run harness-docs`. Until the make target exists, `npm run build` fails with `Makefile is missing target quality`.

## Dev Container (optional)

The `devcontainer` component gives every agent session the same environment: Docker and an editor that supports dev containers (VS Code, Cursor, the `devcontainer` CLI, GitHub Codespaces) are all you need on the host. It is opt-in:

```bash
node scripts/create-harness.mjs <dir> --with devcontainer   # new project, or rerun on an existing one
```

It places two files:

- `.devcontainer/devcontainer.json`: Ubuntu 24.04 with Node pinned to the project's `.nvmrc`, the GitHub CLI, Claude Code (its official dev container feature), and the toolchain feature for the product already in the directory (python, go, rust, java with Maven or Gradle, .NET). Agent logins live in named volumes (`~/.claude`, `~/.codex`, `~/.gemini`), so they survive container rebuilds.
- `.devcontainer/post-create.sh`: installs Codex and Gemini CLI from npm, registers the project's MCP servers with Codex (`register-mcp.sh`, a no-op without the `mcp` component), then runs `bash ./init.sh`, so the first session starts from a verified state. A failing `init.sh` is reported without aborting the container.

Pinning and the toolchain are filled in only when `create-harness` places the file. If you add a stack later, or change `.nvmrc`, edit `devcontainer.json` yourself: an existing file is never rewritten. API keys are not wired in; log in inside the container once (the volumes keep it), or add `remoteEnv` entries such as `"ANTHROPIC_API_KEY": "${localEnv:ANTHROPIC_API_KEY}"`.

## MCP Servers (optional)

The `mcp` component gives the agents the same Model Context Protocol servers. It ships one, [context7](https://github.com/upstash/context7), which looks up current documentation for libraries instead of relying on what the model remembers. It needs no secret. It is opt-in:

```bash
node scripts/create-harness.mjs <dir> --with mcp            # often together with --with devcontainer
```

| Agent | Where it reads the servers | What the component does |
|---|---|---|
| Claude Code | `.mcp.json` (project scope) | places it; Claude Code asks once before starting a project server |
| Gemini CLI | `.gemini/settings.json` | places it with the same servers; Gemini keeps project servers disabled until you trust the folder |
| Codex | `~/.codex/config.toml` (user scope) | `.devcontainer/register-mcp.sh` registers every command server from `.mcp.json` with `codex mcp add`; post-create runs it. Outside the container run `codex mcp add context7 -- npx -y @upstash/context7-mcp` once |

The first start of a server runs `npx`, which downloads the package; an agent can report it as disconnected until that download finishes, so retry once before debugging.

Add a server by editing both `.mcp.json` and `.gemini/settings.json`, then rerun `bash .devcontainer/register-mcp.sh` for Codex. `register-mcp.sh` skips servers without a `command` (remote HTTP servers) and does not pass `env` entries.

## Distribution

Three tools read the manifest as the single source of truth (make and npm mirrors exist):

| Tool | Purpose |
|---|---|
| `create-harness <dir>` | Generates an adopter repo: CORE as-is, templates placed per their `{from, to}` mapping, runtime surfaces created. Writes a Claude Code wrapper in `.claude/skills/` for every skill (feat-071). Never overwrites existing files, and refuses, before copying anything, an existing `package.json` that is not valid JSON (a leading BOM is fine, #129). `--with <component>` (or `--with=<component>`) activates an optional component; `--help` lists them; any other option is refused (#128). |
| `harness-upgrade <dir> --scripts-only [--dry-run]` | After adoption, add missing npm scripts and Make targets only. Existing commands, including `check`, and all agent manuals stay intact. The command backs up only the files it edits. A preview or a repeat with nothing to add creates no backup. |
| `harness-upgrade <dir> [--dry-run] [--apply-scripts]` | **Full upgrade.** Can overwrite `AGENTS.md`, `CLAUDE.md`, `codex.md`, `GEMINI.md` and framework scripts, including local edits. Refuses a directory without `.harness/manifest.json` (one that never adopted the harness, or a typo) and points to `create-harness` (#110); it also refuses, before writing anything, a manifest that is not valid JSON (#129). Otherwise applies an upgrade per the D-010 contract: overwrites mustNotEdit CORE only (`scripts/`, `.harness/selftest/`, the agent shims, the shipped skills named in the manifest's `shippedSkills`, `templates/` except `keep` ones, the manifest classification; project skills added to `skills/` are kept; an optional component's files such as `scripts/verify-all` only where you already have them, #125); migrates shipped legacy self-tests out of `tests/` while preserving other product tests there. Creates the instance files a newer harness declares that your manifest did not, when they are missing: one your manifest already declared and you deleted stays deleted, and `LICENSE` is never created (#111). It also replaces a `.claude/settings.json` that is still the `{}` an older harness wrote (feat-031). Writes or refreshes the Claude Code wrappers in `.claude/skills/` for shipped skills, keeps entries you wrote yourself, and says to run `npm run skills-sync` when a project skill's wrapper is out of date (feat-071). Reports each framework-owned file it changes or adds, and how many were already current; `--dry-run` prints that plan without writing anything, backups included (feat-032). An entry you added to the manifest's `instance` list that the framework's manifest does not classify, and that exists, moves to `productRoots` instead of being dropped, and the report names it. New harness npm scripts and make targets missing from `package.json` and the `Makefile` are listed; with `--apply-scripts` the upgrade adds them itself, after your own, backing both files up first: new names only, an existing script or target is never changed, and a `package.json` that a parse-and-print round trip would reformat (mixed line endings included) is left alone, with the scripts printed instead. A `package.json` without `scripts` gets one. A target is missing only when no rule line of the `Makefile` names it, multi-target rules included; a `Makefile` that `include`s other files gets its targets printed, never added, since the upgrade cannot see what those files define. A continued `.PHONY` gains the names on its last line, and the rest of the adopter's text is kept byte for byte (feat-074, D-079). It points to `progress-migrate` for an old single-file progress log. |
| `harness-audit [dir]` | Local health report: manifest validity, classification coverage, template placement status, skills structure. Exits non-zero on any failure. |

```bash
node scripts/create-harness.mjs my-project    # or: npm run create-harness -- my-project
node scripts/harness-audit.mjs my-project
node scripts/harness-upgrade.mjs my-project --dry-run   # preview: lists each file it would change or add, writes nothing
node scripts/harness-upgrade.mjs my-project
```

### Upgrade Backups

`harness-upgrade` snapshots every file it's about to overwrite before touching anything, and records each file it creates so a restore removes it — a safety net independent of git, for a dirty tree or a mustNotEdit file an adopter edited against policy (feat-012). Backups live in `.harness/backups/` (gitignored — a local safety net, not durable evidence):

```bash
npm run backup-list                        # every backup: id, pinned?, file count, timestamp
npm run backup-pin -- <id>                 # protect a backup from pruning
npm run backup-unpin -- <id>
npm run backup-restore -- <id>             # or: npm run backup-restore -- latest
```

Dedup: an upgrade that changes nothing skips creating a redundant backup (checksummed against the most recent one) — the overwrite still runs. Retention: the 5 most recent *unpinned* backups are kept; pinned backups are never pruned. Restore is per-file: a file that existed before the operation gets its content back; a file the operation created that didn't exist before is removed.

Each command acts on the current directory's backups. Add a directory as the last argument to act on another one (`npm run backup-restore -- <id> <dir>`); the restore command `harness-upgrade` prints names the upgraded directory this way, so it works from the framework clone too (#126). The make forms take it as `DIR=`: `make backup-restore F=<id> DIR=<dir>` (#145).

## Reports and Sweeps

```bash
npm run report       # session digest from .harness/traces/ (last 7 days)
npm run sweep        # archive old traces, prune orphans, report how old the ratings are and manifest drift
```

The sweep never touches instance state — it only organizes runtime trace artifacts.

## Adopting the Framework in Your Project

The seam contract in `.harness/manifest.json` states exactly what ships and what does not:

- **CORE** — ships as-is: `AGENTS.md`, `CLAUDE.md`, `Makefile`, `package.json`, `init.sh`, `scripts/`, `templates/`, `.harness/manifest.json`, `.harness/arch-rules.json`.
- **TEMPLATES** — skeletons you fill in for your project: `LICENSE` (copied once at adoption), `.nvmrc`, project `README.md`, `.gitignore`, `feature-list.json`, `progress.md`, `DECISIONS.md`, `session-handoff.md`, `quality-document.md`, sprint contract, evaluator rubric, and project docs (`docs/PRODUCT.md`, `docs/ARCHITECTURE.md`, `docs/OBSERVABILITY.md`, `docs/TOOLS.md`, `docs/USAGE.md`, `docs/STANDARDS.md`).
- **INSTANCE** — your project's own state, never overwritten by harness upgrades: the root `LICENSE`, `.nvmrc`, and the files you filled from the templates plus your roadmap, progress, and decisions.
- **PRODUCT-OWNED** — your product code. List its directories in the manifest's `productRoots` so the classification rule (arch-005) exempts them.

### Adding commands to an existing project

Run these commands from the **framework checkout** so the tool can read the complete list of commands. Replace `../my-project` with your project directory. Skip the first command if you already adopted the harness.

```bash
node scripts/create-harness.mjs ../my-project
node scripts/harness-upgrade.mjs ../my-project --scripts-only --dry-run
node scripts/harness-upgrade.mjs ../my-project --scripts-only
```

Review the preview before running the last line. `--scripts-only` preserves existing commands and supports compact and indented `package.json`. If it cannot preserve the formatting or a Makefile includes other files, it prints the affected entries for you to merge. Check any name you already use, such as `test`, and chain the harness check with your own where needed.

**Use `--apply-scripts` only for a full upgrade.** It can replace custom `AGENTS.md` and `CLAUDE.md` files and framework scripts, and it can move a shipped `check` chain to `check-full`. Preview that operation separately with `--apply-scripts --dry-run`. The two modes cannot be combined.

### Manual adoption steps

1. Copy CORE files and `templates/` into your repository.
2. Copy each template to its declared destination and fill it in. The manifest's `templates` entries carry the mapping machine-readably: `{ "from": "templates/progress.md", "to": "PROGRESS.md" }` means copy that dashboard skeleton to `PROGRESS.md`; regenerate its generated block after changing feature declarations or adding session notes. Entries with `"keep": true` stay under `templates/` as reference material.

   Put your project's own agent rules in `docs/STANDARDS.md`. If you already have project-specific rules in a root `AGENTS.md` or `CLAUDE.md`, merge them into `docs/STANDARDS.md`: `create-harness` leaves existing files untouched. A full `harness-upgrade` overwrites those CORE files.

   | Template (from) | Destination (to) |
   |---|---|
   | templates/nvmrc | .nvmrc |
   | templates/LICENSE | LICENSE (kept by upgrades) |
   | templates/README.md | README.md |
   | templates/gitignore | .gitignore |
   | templates/progress.md | PROGRESS.md |
   | templates/DECISIONS.md | DECISIONS.md |
   | templates/feature-list.json | feature_list.json |
   | templates/session-handoff.md | session-handoff.md |
   | templates/quality-document.md | docs/quality-document.md |
   | templates/docs/PRODUCT.md | docs/PRODUCT.md |
   | templates/docs/ARCHITECTURE.md | docs/ARCHITECTURE.md |
   | templates/docs/OBSERVABILITY.md | docs/OBSERVABILITY.md |
   | templates/docs/TOOLS.md | docs/TOOLS.md |
   | templates/docs/USAGE.md | docs/USAGE.md |
   | templates/docs/STANDARDS.md | docs/STANDARDS.md |
   | templates/docs/decisions/index.md | docs/decisions/index.md |
   | templates/ci.yml | .github/workflows/ci.yml |
   | templates/sprint-contract.md | (keep — reference) |
   | templates/evaluator-rubric.md | (keep — reference) |
   | templates/clean-state-checklist.md | (keep — reference) |
3. The generated CI workflow runs on pull requests and on pushes to `main` or `master` (edit `branches` if your default branch has another name) with a read-only token (`permissions: contents: read`). Every action it uses, including the setup steps `create-harness` adds for Python and uv, is pinned to a commit SHA with its version as a comment, and check-arch's arch-010 fails on a tag (#144). It uses your `.nvmrc`, runs `npm run setup --if-present`, then `npm run check` and `npm run check-arch`. If the target already held a Python product (`pyproject.toml` or `requirements.txt`), it also sets up Python with `actions/setup-python` (from `.python-version`, else 3.12) so `npm run setup` can install your dependencies; add that step yourself if you add Python later. Edit `.nvmrc` to choose the Node version for your project. The workflow skips the framework's adoption matrix, which runs in this repository's CI; configure your own e2e script to run project-specific end-to-end tests.
4. Add your product directories to `productRoots` in `.harness/manifest.json` (a new adopter starts with an empty list).
5. Add project-specific architecture rules to `.harness/arch-rules.json` as your codebase grows.
6. Run `./init.sh`, then `npm run check` — you are now on the harness.
   `init.sh`, the shell shims and the git hooks must be committed as executable, or `./init.sh` fails with "Permission denied" in a Linux or macOS clone. Git for Windows does not record the bit (`core.fileMode=false`), so in a git repository `create-harness` stages the ones it placed with `git add --chmod=+x`, and outside one it prints that command to run after `git init`. When you copy the files by hand, run it yourself before the first commit, or run the scripts through `bash` (`bash ./init.sh`) (#142).

Customization points (from the manifest):

- MUST edit: feature content (`feature_list.json`), project docs (`docs/`), project arch rules (`.harness/arch-rules.json`).
- MAY edit: extra Makefile targets, project scripts in `package.json`, stack-specific verification in `init.sh`, manifest `productRoots`.
- MUST NOT edit: `scripts/framework-check.mjs`, the manifest classification itself, the PASS/SKIP/FAIL semantics, the feature state machine and WIP=1 contract.

### Replacing `lint`, `typecheck`, `test`, or `build` without losing the harness's own checks (#25)

For a Node project, `lint`, `typecheck`, `test`, and `build` ship pointing at `node scripts/framework-check.mjs <layer>` — which is also how the harness checks itself: `lint` validates skills structure, the generated progress dashboard, and framework docs for unfilled template placeholders; `typecheck` validates `feature_list.json`'s shape; `test` validates the feature dependency graph and the WIP=1/lane contract (the runner's own unit tests run from `./init.sh` instead, see below); `build` validates Make targets and shell shims. `npm run check-arch` (arch-001..008) does **not** duplicate any of this — replacing any of these scripts drops its harness checks from `npm run check`. For a direct product test script, `verify-feature` still checks the graph and WIP itself. Chain the commands to keep both checks on every run.

**Chain the two instead of replacing:**

```json
"scripts": {
  "lint": "node scripts/framework-check.mjs lint && eslint .",
  "typecheck": "node scripts/framework-check.mjs typecheck && tsc --noEmit",
  "test": "node scripts/framework-check.mjs test && jest",
  "build": "node scripts/framework-check.mjs build && tsc -p . --outDir dist"
}
```

Each side must still exit non-zero on its own failure for `&&` to stop the chain correctly — that's true of ordinary CLI tools (eslint, tsc, jest, …) by default. `node scripts/create-harness.mjs <dir> --with <component>` and plain adoption both ship this chained form already where applicable; only an adopter who later overwrites one of these four keys outright (not by appending `&&`) loses the harness side.

Forgot to chain one? `node scripts/harness-audit.mjs` warns, by layer name, the first time it notices a layer script no longer invokes `framework-check.mjs <layer>` at all.

## Verification Semantics

### Connect the product tests before closing a feature

The graph and WIP check can pass while product tests report SKIP. A fresh project can start that way. The example declaration and `add-feature` both require `npm run test` for a code feature. An extra acceptance layer does not replace that suite. After adding or changing scripts, including with `--scripts-only`, run `npm run harness-docs` to refresh `docs/HARNESS.md` before lint.

- For Node, set `"test": "node scripts/framework-check.mjs test && node --test"` in `package.json`, or use your suite in place of `node --test`. Keep an existing product script. The gate also checks the graph when the script runs only your tests. The default Node test reporters show zero passes for an empty or entirely skipped suite, which blocks a required layer.
- For other supported stacks the stock test script runs the detected test command. Install its test tool or chain your own command. A missing tool or a pytest suite with no tests or only skipped tests gives no verification credit. A mixed run with passing and skipped tests can pass.
- For a change across components, include `--layer "Required e2e=npm run e2e"` when declaring it. Set the `e2e` script to the project's end-to-end tests or chain them after `node scripts/framework-check.mjs e2e &&`. For the example feature, move `npm run e2e` from the system chain into its own layer with `"required": true` and a repair hint. The harness relies on this declaration to identify cross-component changes. A passing build cannot cover a missing required e2e.
- A standalone layer with `"required": false` can report SKIP without blocking closure. A failed command still blocks it. The gate shows skipped checks and keeps an optional SKIP as `SKIP` in evidence. It records the resolved product command on successful standard runtime and dedicated e2e layers alongside the existing commit evidence. Older records stay unchanged.

- **PASS** — the layer ran and succeeded; it counts as verified.
- **SKIP** — the layer is not configured; it does not count as verified.
- **SKIP (docs-only change)** — `npm run check` (a runner mode since feat-056) compares the branch with its merge-base with the default branch, plus uncommitted and untracked files. When every changed file is documentation (anything under `docs/`, or a `.md` file outside `skills/` and `templates/`), it runs only `npm run lint`, which already validates the README, AGENTS.md rules, command surfaces and progress log, and reports every other step of `check-full` as SKIP with the reason; those layers are not verified. Any other change, no default-branch base, no changes at all, `npm run check -- --full` (`make check FULL=1`) or `HARNESS_CHECK_FULL=1` runs `npm run check-full`, the full chain. `verify-feature` sets `HARNESS_CHECK_FULL=gate` for its layers, which `npm run check` treats as full, and the shipped CI workflow runs `npm run check -- --full`, so neither ever scopes the check. An adopter whose package.json predates this keeps its `check` chain unchanged until it opts in: when `check` is exactly a chain the harness shipped, `node scripts/harness-upgrade.mjs <dir> --apply-scripts` moves it to `check-full` and points `check` at the runner mode, editing only those two lines of `check` and backing up package.json first (`--dry-run` shows the change); the same flag also adds the harness commands package.json and the Makefile lack (feat-074); a customised `check` is never edited, and the upgrade prints the two scripts to write by hand (D-066, feat-062, D-071).
- **FAIL** — non-zero exit; the chain stops.
- **The default `e2e` layer reports SKIP until you wire your own end-to-end tests.** Point the `e2e` script at them; until then a SKIP is the honest answer, and it does not count as verified. The framework's adoption matrix (throwaway adopter repos across five stacks, a simulated upgrade, the multi-repo component) tests the harness, not your product, so it runs only in the framework's own repository (feat-029, D-040). There it runs only when the branch changes create-harness, harness-upgrade, the adoption matrix, stack-detect, the manifest or `templates/`; otherwise `npm run e2e` reports it as SKIP with the reason. `npm run e2e -- --full`, `npm run check -- --full`, `HARNESS_CHECK_FULL=1` and CI always run it, and `verify-feature` keeps the scope (feat-075, D-080).
- **A fast environment smoke test runs once per session; the full harness suite runs on demand.** The harness's own tests live in `.harness/selftest/` and test CORE files you don't edit, which only change on `harness-upgrade`. What does change between machines is the environment, so `./init.sh` runs only `environment.smoke.mjs` (about 2 seconds): the Node version, git commits, worktrees and a hook through `core.hooksPath` in a throwaway repository, LF line endings, path handling, and the runner on a minimal fixture. `node scripts/framework-check.mjs selftest` runs the same; `selftest --full` runs every self-test (about two and a half minutes), which `harness-upgrade` tells you to do once after upgrading (feat-063, D-072). Their `.selftest.mjs` suffix keeps default `node --test` discovery from picking them up alongside product tests and keeps the harness's own share of a `verify-feature` run to a second or two.

`npm run check-arch` enforces twelve rules: required harness surfaces exist, the feature tracker preserves WIP=1, dependency order, and lane ownership, framework docs contain no template placeholders, the manifest is valid, every tracked file is classified by the manifest, feature declarations carry no leftover inline state (sharded state stays consistent), and three banned patterns in the harness's own code (`os.EOL` in scripts, the `[\/]` separator class in regexes — both behind a Windows bug, D-025 — and `node -e` given an unquoted script with parentheses in a command string, which cmd.exe accepts and sh rejects, arch-009), and one in the CI adopters receive: a workflow template, or a step `create-harness` inserts, using an action by tag instead of commit SHA (arch-010, #144). Two upgrade rules guard against reading npm scripts without handling a UTF-8 BOM and printing apply or restore commands that assume you are in the framework checkout (arch-011, arch-012).

### Banning a pattern

Most product rules are "never write X here": no `useEffect` in components, no direct database import from the UI layer, no `console.log` in library code. Declare them as `forbid` rules instead of writing a grep, which behaves differently on Windows and doesn't report locations (feat-041, D-052):

```json
{
  "id": "arch-101",
  "kind": "forbid",
  "description": "Components never call useEffect",
  "pattern": "\\buseEffect\\(",
  "paths": ["src/components/**/*.{ts,tsx}"],
  "allow": ["src/components/legacy/**"],
  "what": "A component calls useEffect.",
  "why": "Effects in components caused the double-fetch bugs; data loading lives in loaders.",
  "fix": "Move the side effect into the route loader or an event handler."
}
```

- `pattern` is a JavaScript regular expression tested against each line (escape backslashes for JSON).
- `paths` lists the globs to search (`**` spans folders, `*` stays inside one, `{a,b}` picks one); `allow` lists exceptions. Only files git tracks are searched; outside a git repository the rule reports SKIP.
- A violation fails `check-arch` (and therefore `npm run check`) with each match as `file:line: text`, then the rule's what/why/fix — the lines an agent needs to fix it without asking.
- An invalid `pattern`, an empty `paths` list or a malformed `allow` fails the rule with a message naming it.
- A caught mistake becomes the nearest test or lint check that would have caught it, in the same commit as the fix. An architecture rule is for a constraint that holds across the repository; a `forbid` rule for a single mistake makes every later change pay for it.

Two more checks worth knowing about, neither a numbered arch rule:

- **`check-arch` warns (does not fail) on untracked files.** Coverage rules like arch-005 only see what `git ls-files` already tracks — a brand-new file silently passes coverage until it's `git add`ed, then fails once it is. `check-arch` prints a heads-up (`[WARN] N untracked file(s) exist…`) before evaluating rules, so a rule result you're about to read isn't misread as covering a file it can't see yet.
- **`npm run lint` checks the generated `PROGRESS.md` dashboard and `progress/` archive.** The dashboard must match feature declarations/state shards and the dated session files; filenames/headings must agree, and session numbers must be unique and contiguous (file creation order does not matter). Run `node scripts/framework-check.mjs progress-update` to regenerate it; `progress-new "<title>"` starts a note with a heading lint accepts (`### Session NNN — YYYY-MM-DD — <title>`, three `#` and em dashes). From the first note that has a "- Mistakes caught:" line, every note needs one, and each entry must end in what the mistake became: `→ test: <name>`, `→ lint: <check>`, `→ rule: <arch rule id>` (a rule that exists), or `→ no check possible: <reason>`; `none` is fine. A blank section passes lint, so the skeleton does, but `clean-check` fails while the latest note leaves it blank (feat-042).
- **`npm run lint` checks that every MUST rule in `AGENTS.md` says what enforces it** (feat-048): an `<!-- enforced-by: ... -->` comment on the rule's line or the comment lines right below it, naming the gate (an arch rule id must exist in `.harness/arch-rules.json`) or `none — <reason>`. The PASS line counts both; the `none` rules are the ones still enforced only by prose, the list to turn into gates next.
- **`npm run lint` checks that `AGENTS.md` leads where it says** (feat-080, D-083). It is a short contract, so it must name `npm run help` (every command and its arguments), `docs/HARNESS.md` (the generated inventory) and `npm run skill`, and every command, skill, file and link it names must exist; the message gives the line. It reads inline code, links and shell fences, and checks npm scripts, make targets, runner modes, skill names, paths, and a file name on its own in backticks (not `.js`, because product names look the same, nor a suffix such as `.d.ts`). It does not report a placeholder (`<id>`, `NNN`), a path outside the repository (`../`), a command aimed at another package (`--workspace`, `--prefix`, `--filter`, `cd web && …`), or a path under a directory the harness fills as it is used (`progress/`, `.harness/reviews/`, `.harness/logs/`, `.harness/traces/`, `.harness/backups/`). After a full upgrade it can name a harness command your `package.json` lacks: `harness-upgrade <dir> --scripts-only` adds it. In the framework repository lint also fails when a mandatory rule (WIP=1, independent review, a MUST rule, an autonomy limit) is gone from `AGENTS.md`; your own `AGENTS.md` is not checked for them.
- **`npm run typecheck` fails a `passing` feature whose evidence did not come from `verify-feature`** (feat-049): gate evidence (a commit, `checksHash` and layers) backed by its trail in `.harness/trails/` when bound, unbound evidence from `--allow-dirty`, or the gate's older formats (beginning "All verification layers passed via"). Empty, free-text or hand-built evidence fails with the `verify-feature` command to run instead. It stops shortcuts, not forgery: a copied old summary or a forged trail still passes.
