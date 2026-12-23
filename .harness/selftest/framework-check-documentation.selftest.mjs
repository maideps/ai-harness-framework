import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { write, run, cleanup, progressFixture, evidenceFeature, verifyReviewed, git, commitAll, fixture, NODE } from "./framework-check-helpers.mjs";

// ---- feat-082 (D-085): closing a feature asks only for the documentation its change needs ----

const START = "<!-- BEGIN GENERATED VERIFIED FEATURES -->";
const END = "<!-- END GENERATED VERIFIED FEATURES -->";
const QUALITY = "docs/quality-document.md";
const RATINGS = "| Module | Tests |\n|---|---|\n| app/ | B |\n";
const MARKED = `# Quality\n\n## Modules\n\n${RATINGS}\n## Verified Features\n\n${START}\n${END}\n\n## Notes\n\n- Written by hand: keep $& me.\n`;
const UNMARKED = `# Quality\n\n## Modules\n\n${RATINGS}\n## Notes\n\n- Nothing yet.\n`;

const read = (root, rel) => readFileSync(path.join(root, rel), "utf8");
const ok = (result) => (assert.equal(result.exit, 0, result.output), result);
const setState = (root, id, state, evidence = "") => write(root, `.harness/state/${id}.json`, `${JSON.stringify({ state, evidence }, null, 2)}\n`);
const day = (number) => `2026-12-${String(number).padStart(2, "0")}T10:00:00.000Z`;
const evidence = (commit, timestamp, extra = {}) => JSON.stringify({
  summary: "All verification layers passed", timestamp, commit, dirty: false, bound: true, checksHash: "0123456789abcdef",
  layers: [
    { label: "Layer 1: Static checks", cmd: "a", result: "PASS", skipReported: false },
    { label: "Layer 2: Runtime tests", cmd: "b", result: "PASS", skipReported: true },
    { label: "Extra", cmd: "c", result: "SKIP", skipReported: true },
  ],
  review: { file: ".harness/reviews/x.md", reviewer: "subagent" }, ...extra,
});
const scripts = (names) => `${JSON.stringify({ name: "x", private: true, scripts: Object.fromEntries(names.map((name) => [name, "node app/greet.mjs"])) }, null, 2)}\n`;

// The lines clean-check prints under one of its headings.
function section(root, heading) {
  const { output } = run(root, "clean-state-check");
  return (output.replace(/\r\n/g, "\n").split(`--- ${heading} ---\n`)[1] ?? "").split("\n\n")[0];
}

function repo(features = [evidenceFeature()], { quality = MARKED, note = true, commands = ["check"], makefile = "check:\n\t@echo ok\n" } = {}) {
  const root = progressFixture(note ? [{ number: 1 }] : [], features, { generate: false });
  write(root, ".harness/manifest.json", "{}\n");
  write(root, "package.json", scripts(commands));
  write(root, "Makefile", makefile);
  write(root, "README.md", "# App\n\nIt greets.\n");
  write(root, "app/greet.mjs", "export const greet = () => 'hello';\n");
  if (quality !== null) write(root, QUALITY, quality);
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "test@example.com");
  git(root, "config", "user.name", "Test");
  git(root, "config", "core.autocrlf", "false");
  ok(run(root, "progress-update"));
  commitAll(root, "base");
  return root;
}

// The app changes, is committed and passes the gate.
function pass(root, id, timestamp = day(1), extra = {}) {
  write(root, `app/${id}.mjs`, "export default 1;\n");
  const commit = commitAll(root, `feat: ${id}`);
  setState(root, id, "passing", evidence(commit, timestamp, extra));
  ok(run(root, "progress-update"));
  return commit;
}

test("add-feature --readme: the feature closes without a README change; one without the reason does not (feat-082)", () => {
  const root = repo([]);
  try {
    ok(run(root, "add-feature", ["feat-001", "Tidy", "up", "--readme", "Internal: no user sees it."]));
    ok(run(root, "add-feature", ["feat-002", "Greet"]));
    const declared = () => JSON.parse(read(root, "feature_list.json")).features;
    assert.equal(declared()[0].readme, "Internal: no user sees it.");
    assert.ok(!("readme" in declared()[1]), "nothing is declared unless it is given");
    ok(run(root, "arch:sharded-state"));

    const before = read(root, "feature_list.json");
    for (const blank of ["", "   "]) {
      const refused = run(root, "add-feature", ["feat-003", "Blank", "--readme", blank]);
      assert.equal(refused.exit, 1, refused.output);
      assert.match(refused.output, /--readme requires a value/);
    }
    assert.equal(read(root, "feature_list.json"), before);
    assert.match(run(root, "add-feature").output, /\[--readme <reason>\]/);
    assert.match(run(root, "help").output, /add-feature -- .*\[--readme <reason>\]/);

    pass(root, "feat-001");
    assert.match(section(root, "README"), /\[PASS\]/);
    pass(root, "feat-002", day(2));
    assert.match(section(root, "README"), /\[FAIL\] README\.md was last changed before feat-002 passed.*if users see no change, ask a person to approve/);
  } finally {
    cleanup(root);
  }
});

test("shape and clarify ask about README.md before a person approves the declaration (feat-082)", () => {
  const root = repo([evidenceFeature(), evidenceFeature({ id: "feat-002", readme: "Internal: no user sees it." })]);
  try {
    const shape = ok(run(root, "shape", ["greet people"])).output;
    assert.match(shape, /\n {2}7\. .*user.*README\.md/);
    assert.match(shape, /add-feature -- .*\[--readme "<reason>"\]/);

    const visible = ok(run(root, "clarify", ["feat-001"])).output;
    assert.match(visible, /^README\.md: must change after the feature passes/m);
    assert.match(visible, /\n {2}6\. .*user.*README\.md/);
    assert.match(ok(run(root, "clarify", ["feat-002"])).output, /^README\.md: needs no change — Internal: no user sees it\.$/m);
  } finally {
    cleanup(root);
  }
});

test("clean-check: a new npm script or Make target must be named in README.md or docs/, whatever the readme reason (feat-082)", () => {
  for (const readme of [undefined, "Internal: no user sees it."]) {
    const root = repo([evidenceFeature(readme ? { readme } : {})]);
    try {
      write(root, "progress/002-2026-10-02.md", "### Session 002 — 2026-10-02 — Now\n\n- Session notes.\n");
      assert.match(section(root, "New Commands"), /\[PASS\] No npm script or Make target is new since progress\/001-2026-10-01\.md/);

      write(root, "package.json", `\uFEFF${scripts(["check", "export", "export:csv"])}`); // PowerShell 5.1 writes a BOM
      write(root, "Makefile", "OUT := x\nLATER ::= y\ncheck:\n\t@echo ok\nexport print: check\n\t@echo ok\nseed::\n\t@echo ok\nout/app: check\n\t@echo ok\n");
      write(root, "README.md", "# App\n\nIt greets. It can export and print.\n\n<!-- `npm run export` -->\n");
      write(root, "docs/HARNESS.md", "`npm run export`, `npm run export:csv`, `make print`, `make seed`\n");
      pass(root, "feat-001");
      const failing = section(root, "New Commands");
      assert.match(failing, /\[FAIL\].*progress\/001-2026-10-01\.md/);
      const named = failing.match(/`[^`]+`/g).map((name) => name.slice(1, -1));
      assert.deepEqual(named.filter((name) => /^(?:npm run|make) /.test(name)).sort(), ["make export", "make print", "make seed", "npm run export", "npm run export:csv"]);
      assert.equal(run(root, "clean-state-check").exit, 1);

      // A longer name does not document a shorter one, in either order.
      write(root, "docs/guide.md", "Run `npm run export:csv`, `make print-all` or `make seed`.\n");
      assert.match(section(root, "New Commands"), /`npm run export`/);
      assert.doesNotMatch(section(root, "New Commands"), /export:csv|make seed/);

      // A name alone in backticks may be a file, a key or a tool: it documents no command.
      write(root, "docs/guide.md", "Run `npm run export:csv` or `make seed`. The `export` key names a `print` tool.\n");
      assert.match(section(root, "New Commands"), /`npm run export`, `make export`, `make print`\. .*evidence-check/);

      write(root, "docs/guide.md", "Run `npm run export:csv` or `make seed`. `npm run export` writes a file.\n\n```bash\nmake export\nmake print   # on paper\n```\n");
      assert.match(section(root, "New Commands"), /\[PASS\] README\.md or docs\/ names each new command: export, export:csv, print, seed$/m);
      rmSync(path.join(root, "docs/guide.md"));
      write(root, "README.md", "# App\n\nnpm run export, npm run -s export:csv, then `make print seed export`.\n");
      assert.match(section(root, "New Commands"), /\[PASS\]/);
    } finally {
      cleanup(root);
    }
  }
});

test("clean-check: reads every target a Makefile's rules define, and nothing from its text (feat-082)", () => {
  const root = repo();
  try {
    write(root, "progress/002-2026-10-02.md", "### Session 002 — 2026-10-02 — Now\n\n- Session notes.\n");
    write(root, "Makefile", [
      "define HELP",
      "Usage: make <target>",
      "Targets you can run: see below",
      "endef",
      "ifeq ($(CI),a:b)",
      "endif",
      ".PHONY: check db.reset docker/build",
      "check:",
      "\t@echo not: a rule",
      "db.reset: check",
      "_seed 2fa:",
      "docker/build:",
      "main.o: main.c",
      "one \\",
      "  two: check",
      "\t@echo a \\",
      "three: b",
      "",
    ].join("\n"));
    const named = [...section(root, "New Commands").matchAll(/`make ([^`]+)`/g)].map((match) => match[1]);
    assert.deepEqual(named.sort(), ["2fa", "_seed", "db.reset", "docker/build", "one", "two"]);
    write(root, "docs/guide.md", "`make 2fa _seed`, `make db.reset`, `make docker/build`, `make one two`.\n");
    assert.match(section(root, "New Commands"), /\[PASS\]/);
  } finally {
    cleanup(root);
  }
});

test("clean-check: says the new commands were not checked when git cannot name the previous note (feat-082)", () => {
  const first = repo([evidenceFeature()], { note: false });
  try {
    write(first, "progress/001-2026-10-01.md", "### Session 001 — 2026-10-01 — First\n\n- Session notes.\n");
    write(first, "package.json", scripts(["check", "export"]));
    assert.match(section(first, "New Commands"), /^ {2}\[WARN\] New commands not checked: this is the first session note$/);
  } finally {
    cleanup(first);
  }
  const source = repo();
  const holder = fixture();
  const clone = path.join(holder, "shallow");
  try {
    write(source, "package.json", scripts(["check", "export"]));
    write(source, "progress/002-2026-10-02.md", "### Session 002 — 2026-10-02 — Now\n\n- Session notes.\n");
    commitAll(source, "second");
    assert.match(section(source, "New Commands"), /\[FAIL\]/);
    git(holder, "clone", "-q", "--depth", "1", pathToFileURL(source).href, clone);
    assert.match(section(clone, "New Commands"), /^ {2}\[WARN\] New commands not checked: git has no commit for progress\/001-2026-10-01\.md$/);
  } finally {
    cleanup(source);
    cleanup(holder);
  }
});

test("progress-update: writes the last ten verified features between the marks and nothing around them (feat-082)", () => {
  const ids = Array.from({ length: 12 }, (_, index) => `feat-${String(index + 1).padStart(3, "0")}`);
  const root = repo(ids.map((id) => evidenceFeature({ id, name: `Name ${id}` })));
  try {
    assert.match(read(root, QUALITY), new RegExp(`${START}\n- No feature has passed the gate yet\\.\n${END}`));
    // Declared order is not the order they passed in.
    ids.forEach((id, index) => setState(root, id, "passing", evidence(`abc${String(index).padStart(4, "0")}`, day(20 - index))));
    setState(root, "feat-012", "active", evidence("fffffff", day(28)));
    write(root, ".harness/reviews/feat-001.md", "Reviewer: subagent\n\n## Findings\n\n- [fixed abc1234] one\n- [fixed abc1234] two\n- [accepted: known] three\n");
    write(root, ".harness/reviews/feat-002.md", "Reviewer: subagent\n\n## Findings\n\nnone\n");
    setState(root, "feat-003", "passing", evidence("abc0002", day(18), { review: "skipped" }));
    for (const eol of ["\n", "\r\n"]) {
      const hand = MARKED.replaceAll("\n", eol);
      write(root, QUALITY, hand);
      const stale = run(root, "lint:progress-log");
      assert.equal(stale.exit, 1, stale.output);
      assert.match(stale.output, /docs\/quality-document\.md.*edited by hand or is out of date.*progress-update/);
      assert.match(section(root, "Quality Document"), /\[FAIL\] docs\/quality-document\.md.*progress-update/);
      ok(run(root, "progress-update"));
      const text = read(root, QUALITY);
      const [before, rest] = text.split(START);
      const [block, after] = rest.split(END);
      assert.equal(`${before}${START}${eol}${END}${after}`, hand, "every hand-written line stays");
      const lines = block.trim().split(eol);
      assert.deepEqual(lines.map((line) => line.match(/feat-\d+/)[0]), ids.slice(0, 10));
      assert.equal(lines[0], `- feat-001 — Name feat-001: PASS at abc0000 (${day(20)}) — Layer 1: Static checks PASS; Layer 2: Runtime tests PASS (SKIP reported); Extra SKIP; review by subagent: 2 fixed, 1 accepted`);
      assert.match(lines[1], /; review by subagent: no findings$/);
      assert.match(lines[2], /; review skipped by a person$/);
      ok(run(root, "lint:progress-log"));
      assert.match(section(root, "Quality Document"), /^ {2}\[PASS\]/, "no hand-written line is asked for");
      ok(run(root, "progress-update"));
      assert.equal(read(root, QUALITY), text, "running it again changes nothing");

      write(root, QUALITY, text.replace("2 fixed", "3 fixed"));
      assert.equal(run(root, "lint:progress-log").exit, 1);
    }

    // A finding opened after the gate is not hidden behind the settled ones.
    write(root, ".harness/reviews/feat-002.md", "Reviewer: subagent\n\n## Findings\n\n- [fixed abc1234] one\n- [open] two\n");
    ok(run(root, "progress-update"));
    assert.match(read(root, QUALITY), /feat-002 — .*review by subagent: 1 fixed, 0 accepted, 1 open\r?\n/);

    // Broken marks: nothing is guessed, and nothing is written.
    setState(root, "feat-012", "passing", evidence("abcffff", day(29)));
    const dashboard = read(root, "PROGRESS.md");
    for (const broken of [MARKED.replace(END, ""), MARKED.replace(END, `${END}\n${START}\n${END}`), `${END}\n${START}\n`]) {
      write(root, QUALITY, broken);
      const refused = run(root, "progress-update");
      assert.equal(refused.exit, 1, refused.output);
      assert.match(refused.output, /docs\/quality-document\.md must have one pair of marks/);
      assert.equal(read(root, QUALITY), broken);
      assert.equal(read(root, "PROGRESS.md"), dashboard);
      const notes = readdirSync(path.join(root, "progress"));
      assert.match(run(root, "progress-new", ["Next"]).output, /docs\/quality-document\.md must have one pair of marks/);
      assert.deepEqual(readdirSync(path.join(root, "progress")), notes, "a refused note leaves nothing behind");
    }
  } finally {
    cleanup(root);
  }
});

test("a quality document without the marks keeps today's checks and is never rewritten (feat-082)", () => {
  const root = repo([evidenceFeature()], { quality: UNMARKED });
  try {
    pass(root, "feat-001");
    assert.equal(read(root, QUALITY), UNMARKED);
    ok(run(root, "lint:progress-log"));
    assert.match(section(root, "Quality Document"), /\[FAIL\] docs\/quality-document\.md does not mention feat-001\. Add a line/);
    write(root, QUALITY, `${UNMARKED}- feat-001: greets.\n`);
    assert.match(section(root, "Quality Document"), /\[PASS\] docs\/quality-document\.md mentions every gate-verified feature \(1\)/);
    // Adding the marks is what turns the policy on.
    write(root, QUALITY, `${UNMARKED}\n${START}\n${END}\n`);
    ok(run(root, "progress-update"));
    assert.match(section(root, "Quality Document"), /\[PASS\] docs\/quality-document\.md lists the features that passed the gate/);
  } finally {
    cleanup(root);
  }
});

test("lint: the generated block does not pass for filling in the quality template (feat-082)", () => {
  const root = repo();
  try {
    write(root, ".harness/manifest.json", `${JSON.stringify({ templates: [{ from: "templates/quality-document.md", to: QUALITY }] })}\n`);
    write(root, "templates/quality-document.md", MARKED);
    write(root, "docs/PRODUCT.md", "# Product\n");
    pass(root, "feat-001");
    assert.match(read(root, QUALITY), /- feat-001 — One: PASS/);
    assert.match(run(root, "arch:no-placeholders").output, /docs\/quality-document\.md is unchanged from its template/);
    write(root, QUALITY, read(root, QUALITY).replace("| app/ | B |", "| app/ | A |"));
    ok(run(root, "arch:no-placeholders"));
  } finally {
    cleanup(root);
  }
});

test("verify-feature: writes the block, and only a hand edit of the document counts as uncommitted (feat-082)", () => {
  const layers = [{ label: "L", cmd: `${NODE} -e "process.exit(0)"`, repair: "r" }];
  const root = repo([evidenceFeature({ layers, state: "active" }), evidenceFeature({ id: "feat-002", name: "Two", layers })]);
  try {
    ok(verifyReviewed(root, ["feat-001"]));
    assert.match(read(root, QUALITY), /- feat-001 — One: PASS at \w+ \([^)]+\) — L PASS; review by subagent: no findings\n/);
    assert.match(git(root, "status", "--porcelain"), /docs\/quality-document\.md/);

    setState(root, "feat-002", "active");
    ok(verifyReviewed(root, ["feat-002"]));
    assert.match(read(root, QUALITY), /- feat-002 — Two: PASS[^\n]*\n- feat-001 — One: PASS/);

    write(root, QUALITY, read(root, QUALITY).replace("keep $& me", "changed"));
    const refused = verifyReviewed(root, ["feat-002"]);
    assert.equal(refused.exit, 1, refused.output);
    assert.match(refused.output, /docs\/quality-document\.md/);
  } finally {
    cleanup(root);
  }
});

// ---- Ratings belong to periodic reviews: npm run sweep says how old they are ----

const rate = (root, grade) => write(root, QUALITY, read(root, QUALITY).replace(/\| app\/ \| \w \|/, `| app/ | ${grade} |`));

test("ratings-age: counts the features that passed since the ratings table last changed (feat-082)", () => {
  const root = repo(["feat-001", "feat-002", "feat-003"].map((id) => evidenceFeature({ id })));
  try {
    const age = () => ok(run(root, "ratings-age")).output.trim();
    pass(root, "feat-001");
    commitAll(root, "close feat-001");
    assert.match(age(), /^1 feature passed .*since the ratings in docs\/quality-document\.md last changed.*: feat-001$/);

    rate(root, "A");
    assert.match(age(), /^0 features passed/, "a change not committed yet counts");
    const rated = commitAll(root, "rate the modules");
    assert.match(age(), new RegExp(`^0 features passed .*\\(${rated}`));

    pass(root, "feat-002", day(2));
    write(root, QUALITY, read(root, QUALITY).replace("## Notes\n", "## Notes\n\n| Tool | Use |\n|---|---|\n| node | runs it |\n").replace("|---|---|", "| :--- | ---- |"));
    commitAll(root, "close feat-002; another table and its column widths are not ratings");
    pass(root, "feat-003", day(3));
    assert.match(age(), new RegExp(`^2 features passed .*\\(${rated}.*: feat-002, feat-003$`));
    // A change to the shard of a feature that had already passed is not a new pass.
    const shard = JSON.parse(read(root, ".harness/state/feat-001.json"));
    write(root, ".harness/state/feat-001.json", `${JSON.stringify({ ...shard, clarifications: "none" }, null, 2)}\n`);
    assert.match(age(), /^2 features passed /);
  } finally {
    cleanup(root);
  }
});

test("ratings-age: says it cannot tell instead of guessing (feat-082)", () => {
  const root = repo();
  const holder = fixture();
  const clone = path.join(holder, "shallow");
  const unknown = (where, reason) => assert.match(ok(run(where, "ratings-age")).output.trim(), reason);
  try {
    pass(root, "feat-001");
    commitAll(root, "close feat-001");
    git(holder, "clone", "-q", "--depth", "1", pathToFileURL(root).href, clone);
    unknown(clone, /^Cannot tell how many features passed since the last rating: .*shallow clone/);
    rate(root, "A");
    commitAll(root, "rate");
    write(root, "app/more.mjs", "1\n");
    commitAll(root, "more");
    rmSync(clone, { recursive: true, force: true });
    git(holder, "clone", "-q", "--depth", "3", pathToFileURL(root).href, clone);
    unknown(clone, /^0 features passed/); // the change is within what the clone holds

    write(root, QUALITY, read(root, QUALITY).replace("| Module |", "| Area |"));
    unknown(root, /^Cannot tell .*: docs\/quality-document\.md has no table whose first column is Module/);
    rmSync(path.join(root, QUALITY));
    unknown(root, /^Cannot tell .*: docs\/quality-document\.md is missing/);
    write(holder, QUALITY, MARKED);
    assert.equal(spawnSync("git", ["rev-parse"], { cwd: holder }).status === 0, false);
    unknown(holder, /^Cannot tell .*: no git history here/);
  } finally {
    cleanup(root);
    cleanup(holder);
  }
});
