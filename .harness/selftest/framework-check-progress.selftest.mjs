import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fixture, write, run, cleanup, baseManifest, featureListFixture, gitFeatureFixture, evidenceFeature, writeDeclarations, progressFixture, todayLocal, git, commitAll, prFixture, PLAN } from "./framework-check-helpers.mjs";

test("clean-state-check: scans the directories derived from productRoots, not hardcoded roots", () => {
  const root = fixture();
  try {
    write(root, ".harness/manifest.json", `${JSON.stringify(baseManifest({ productRoots: ["repositories/"] }))}\n`);
    write(root, "repositories/app/debug.js", "debugger;\n");
    write(root, "src/unrelated.js", "debugger;\n");
    const result = run(root, "clean-state-check", [], { DEBUG_SCAN_PATHS: "" });
    assert.match(result.output, /repositories[\\/]app[\\/]debug\.js:1: debugger;/);
    assert.doesNotMatch(result.output, /src[\\/]unrelated\.js/);
  } finally {
    cleanup(root);
  }
});

// ---- feat-051 (D-060): README stays current with the app --------------------

// A git repository where README.md is committed first and feat-001's code later; feat-001 is
// passing with bound evidence naming the code commit (`at`: "readme" or "code").
function readmeFixture({ readmeAfter = false, extra = [] } = {}) {
  const root = gitFeatureFixture([evidenceFeature({ state: "active" }), ...extra]);
  const gitIn = (...args) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: root, encoding: "utf8" });
  write(root, "README.md", "# App\n\nGreets people.\n");
  gitIn("add", "-A");
  gitIn("commit", "-q", "-m", "readme");
  write(root, "app.mjs", "export const greet = () => 'hi';\n");
  gitIn("add", "-A");
  gitIn("commit", "-q", "-m", "code");
  const codeCommit = gitIn("rev-parse", "--short", "HEAD").stdout.trim();
  const evidence = JSON.stringify({ summary: "All verification layers passed via node scripts/framework-check.mjs verify-feature", timestamp: "2026-11-17T10:00:00.000Z", commit: codeCommit, dirty: false, bound: true, checksHash: "0123456789abcdef", layers: [] });
  write(root, ".harness/state/feat-001.json", `${JSON.stringify({ state: "passing", evidence }, null, 2)}\n`);
  if (readmeAfter) {
    write(root, "README.md", "# App\n\nGreets people with hi.\n");
    gitIn("add", "README.md");
    gitIn("commit", "-q", "-m", "describe hi");
  }
  return { root, gitIn, codeCommit };
}

const readmeLine = (result) => result.output.split(/\r?\n/).find((line) => line.includes("README.md") && /\[(PASS|FAIL|WARN)\]/.test(line)) ?? "";

test("clean-state-check: fails while README.md predates the latest verified feature, passes once it changes (feat-051)", () => {
  const stale = readmeFixture();
  try {
    assert.match(readmeLine(run(stale.root, "clean-state-check")), new RegExp(`\\[FAIL\\] README\\.md was last changed before feat-001 passed \\(${stale.codeCommit}\\)\\. Contrast it with the repository \\(the readme-review skill\\) and update it to describe what the app does now`));
    write(stale.root, "README.md", "# App\n\nGreets people with hi.\n");
    assert.match(readmeLine(run(stale.root, "clean-state-check")), /\[PASS\] README\.md has changes since feat-001 passed \(uncommitted\)/);
  } finally {
    cleanup(stale.root);
  }
  const fresh = readmeFixture({ readmeAfter: true });
  try {
    assert.match(readmeLine(run(fresh.root, "clean-state-check")), new RegExp(`\\[PASS\\] README\\.md changed at or after feat-001 passed \\(${fresh.codeCommit}\\)`));
  } finally {
    cleanup(fresh.root);
  }
});

test("clean-state-check: a feature that declares readme is skipped; an unknown commit warns (feat-051)", () => {
  const { root } = readmeFixture({ readmeAfter: true });
  try {
    // feat-002 passed later with no user-visible change: the README is still judged against feat-001.
    const declarations = JSON.parse(readFileSync(path.join(root, "feature_list.json"), "utf8"));
    declarations.features.push({ ...evidenceFeature({ id: "feat-002", name: "Two" }), readme: "internal refactor, nothing users see" });
    writeDeclarations(root, declarations.features);
    const evidence = JSON.stringify({ summary: "All verification layers passed via node scripts/framework-check.mjs verify-feature", timestamp: "2026-11-18T10:00:00.000Z", commit: "fffffff", dirty: false, bound: true, checksHash: "0123456789abcdef", layers: [] });
    write(root, ".harness/state/feat-002.json", `${JSON.stringify({ state: "passing", evidence }, null, 2)}\n`);
    assert.match(readmeLine(run(root, "clean-state-check")), /\[PASS\] README\.md changed at or after feat-001 passed/);

    delete declarations.features[1].readme;
    writeDeclarations(root, declarations.features);
    assert.match(readmeLine(run(root, "clean-state-check")), /\[WARN\] cannot tell whether README\.md changed after feat-002 passed: commit fffffff is not in this clone's history/);
  } finally {
    cleanup(root);
  }
});

test("clean-state-check: fails until docs/quality-document.md mentions every gate-verified feature (feat-034)", () => {
  const bound = JSON.stringify({ summary: "s", commit: "abc1234", dirty: false, bound: true, checksHash: "0123456789abcdef", layers: [] });
  const legacy = JSON.stringify({ summary: "s", commit: "abc1234", dirty: true, layers: [] });
  const root = featureListFixture([
    evidenceFeature({ state: "passing", evidence: bound }),
    evidenceFeature({ id: "feat-002", name: "Two", state: "passing", evidence: legacy }),
  ]);
  try {
    const qualityLine = (result) => result.output.split(/\r?\n/).find((line) => line.includes("quality-document")) ?? "";
    assert.match(qualityLine(run(root, "clean-state-check")), /\[WARN\] docs\/quality-document\.md is missing/);

    write(root, "docs/quality-document.md", "# Quality\n\nNothing rated yet.\n");
    const missing = run(root, "clean-state-check");
    assert.equal(missing.exit, 1);
    assert.match(qualityLine(missing), /\[FAIL\] docs\/quality-document\.md does not mention feat-001\. Add a line/);
    assert.doesNotMatch(qualityLine(missing), /feat-002/, "evidence recorded before feat-030 is not checked");

    write(root, "docs/quality-document.md", "# Quality\n\n## Notes\n\n- feat-001: greeting, app/greet.mjs rated A.\n");
    assert.match(qualityLine(run(root, "clean-state-check")), /\[PASS\] docs\/quality-document\.md mentions every gate-verified feature \(1\)/);
    // A longer id that merely contains the feature's id does not count.
    write(root, "docs/quality-document.md", "- feat-0010 only\n");
    assert.match(qualityLine(run(root, "clean-state-check")), /\[FAIL\]/);
  } finally {
    cleanup(root);
  }
});

test("clean-state-check: nothing to rate when no feature has gate evidence (feat-034)", () => {
  const root = featureListFixture([evidenceFeature({ state: "planned" })]);
  try {
    assert.match(run(root, "clean-state-check").output, /\[PASS\] No gate-verified features to rate yet/);
  } finally {
    cleanup(root);
  }
});

test("lifecycle commands refresh the generated PROGRESS.md, so the next lint passes", () => {
  const root = progressFixture([{ number: 1, date: "2026-10-01" }], [
    { id: "feat-001", name: "First", state: "passing", evidence: "verified" },
  ]);
  try {
    const added = run(root, "add-feature", ["feat-002", "Second", "--depends", "feat-001"]);
    assert.equal(added.exit, 0, added.output);
    assert.match(readFileSync(path.join(root, "PROGRESS.md"), "utf8"), /Planned features \(1\): feat-002 — Second/);
    assert.equal(run(root, "lint:progress-log").exit, 0);

    const activated = run(root, "activate", ["feat-002", "--skip-clarify"]);
    assert.equal(activated.exit, 0, activated.output);
    assert.match(readFileSync(path.join(root, "PROGRESS.md"), "utf8"), /Active feature: feat-002 — Second/);
    const lint = run(root, "lint:progress-log");
    assert.equal(lint.exit, 0, lint.output);
  } finally {
    cleanup(root);
  }
});

test("lifecycle commands leave a progress log without a generated block alone", () => {
  const root = progressFixture([], [{ id: "feat-001", name: "First", state: "passing", evidence: "verified" }], {
    generate: false,
  });
  const legacy = "# Progress Log\n\nHand-written notes, from before the generated dashboard.\n";
  write(root, "PROGRESS.md", legacy);
  try {
    const added = run(root, "add-feature", ["feat-002", "Second"]);
    assert.equal(added.exit, 0, added.output);
    assert.equal(readFileSync(path.join(root, "PROGRESS.md"), "utf8"), legacy);
  } finally {
    cleanup(root);
  }
});

test("progress-migrate: moves a single-file log into progress/ and generates the dashboard (feat-019)", () => {
  const root = progressFixture([], [{ id: "feat-001", name: "First", state: "passing", evidence: "verified" }], {
    generate: false,
  });
  write(root, "PROGRESS.md", "# Progress Log\n\n## Current Verified State\n\n- Kept by hand, before the generated dashboard.\n\n## Session Log\n\n### Session 1 — 2026-10-01\n\n- Scaffolded.\n\n### Session 002 — 2026-10-02 — Second\n\n- Built the first feature.\n");
  try {
    const result = run(root, "progress-migrate");
    assert.equal(result.exit, 0, result.output);
    assert.equal(readFileSync(path.join(root, "progress/001-2026-10-01.md"), "utf8"), "### Session 001 — 2026-10-01\n\n- Scaffolded.\n");
    assert.match(readFileSync(path.join(root, "progress/002-2026-10-02.md"), "utf8"), /^### Session 002 — 2026-10-02 — Second\n\n- Built the first feature\.\n$/);
    const dashboard = readFileSync(path.join(root, "PROGRESS.md"), "utf8");
    assert.match(dashboard, /<!-- BEGIN GENERATED PROGRESS -->/);
    assert.match(dashboard, /\(progress\/002-2026-10-02\.md\)/);
    assert.doesNotMatch(dashboard, /Kept by hand/);
    const lint = run(root, "lint:progress-log");
    assert.equal(lint.exit, 0, lint.output);
    const again = run(root, "progress-migrate");
    assert.equal(again.exit, 0, again.output);
    assert.match(again.output, /already uses the generated dashboard/);
  } finally {
    cleanup(root);
  }
});

test("progress-migrate: refuses a log with gaps and changes nothing", () => {
  const root = progressFixture([], [], { generate: false });
  const content = "# Progress Log\n\n## Current Verified State\n\n- Kept by hand, before the generated dashboard.\n\n## Session Log\n\n### Session 001 — 2026-10-01\n\n- One.\n\n### Session 003 — 2026-10-03\n\n- Three.\n";
  write(root, "PROGRESS.md", content);
  try {
    const result = run(root, "progress-migrate");
    assert.equal(result.exit, 1, result.output);
    assert.match(result.output, /without gaps or repeats; nothing was migrated/);
    assert.equal(existsSync(path.join(root, "progress")), false);
    assert.equal(readFileSync(path.join(root, "PROGRESS.md"), "utf8"), content);
  } finally {
    cleanup(root);
  }
});

test("lint:progress-log: checks a generated dashboard and contiguous session index", () => {
  const root = progressFixture([
    { number: 1, date: "2026-10-01" },
    { number: 2, date: "2026-10-02" },
  ], [
    { id: "feat-001", name: "First", state: "passing", evidence: "verified at 2026-10-01T10:00:00Z" },
    { id: "feat-002", name: "Second", state: "active", evidence: "started" },
    { id: "feat-003", name: "Third", state: "blocked" },
  ]);
  try {
    const result = run(root, "lint:progress-log");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /dashboard is current \(2 sessions\)/);
    const dashboard = readFileSync(path.join(root, "PROGRESS.md"), "utf8");
    assert.match(dashboard, /Active feature: feat-002 — Second/);
    assert.match(dashboard, /Passing features \(1\): feat-001 — First/);
    assert.match(dashboard, /Failing\/blocked features: feat-003 — Third/);
    assert.match(dashboard, /Last evidence: feat-001 — First — verified at 2026-10-01T10:00:00Z/);
    assert.match(dashboard, /\[Session 002 — 2026-10-02 — Session 002\]\(progress\/002-2026-10-02\.md\)/);
  } finally {
    cleanup(root);
  }
});

test("progress-update: displays structured verification evidence and selects the latest timestamp", () => {
  const root = progressFixture([], [
    {
      id: "feat-001",
      name: "First",
      state: "passing",
      evidence: JSON.stringify({ summary: "Earlier verification passed", timestamp: "2026-10-01T10:00:00Z" }),
    },
    {
      id: "feat-002",
      name: "Second",
      state: "passing",
      evidence: JSON.stringify({ summary: "Latest verification passed", timestamp: "2026-10-02T10:00:00Z" }),
    },
  ]);
  try {
    const dashboard = readFileSync(path.join(root, "PROGRESS.md"), "utf8");
    assert.match(dashboard, /Last evidence: feat-002 — Second — Latest verification passed \(2026-10-02T10:00:00Z\)/);
    assert.doesNotMatch(dashboard, /"summary"/);
  } finally {
    cleanup(root);
  }
});

test("lint:progress-log: allows session files created out of order", () => {
  const root = progressFixture([
    { number: 1, date: "2026-10-01" },
    { number: 3, date: "2026-10-03" },
    { number: 2, date: "2026-10-02" },
  ]);
  try {
    const result = run(root, "lint:progress-log");
    assert.equal(result.exit, 0, result.output);
    const dashboard = readFileSync(path.join(root, "PROGRESS.md"), "utf8");
    assert.ok(dashboard.indexOf("Session 002") < dashboard.indexOf("Session 003"));
  } finally {
    cleanup(root);
  }
});

test("lint:progress-log: fails when two files use the same session number", () => {
  const root = progressFixture([
    { number: 1, date: "2026-10-01" },
    { number: 1, date: "2026-10-02" },
  ], [], { generate: false });
  try {
    const result = run(root, "lint:progress-log");
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /duplicate session number: Session 1/);
  } finally {
    cleanup(root);
  }
});

test("lint:progress-log: fails on a gap in the session files", () => {
  const root = progressFixture([
    { number: 1, date: "2026-10-01" },
    { number: 3, date: "2026-10-03" },
  ], [], { generate: false });
  try {
    const result = run(root, "lint:progress-log");
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /missing Session 2/);
  } finally {
    cleanup(root);
  }
});

test("lint:progress-log: passes with no session files yet", () => {
  const root = progressFixture();
  try {
    const result = run(root, "lint:progress-log");
    assert.equal(result.exit, 0, result.output);
    assert.match(readFileSync(path.join(root, "PROGRESS.md"), "utf8"), /No sessions recorded yet/);
  } finally {
    cleanup(root);
  }
});

test("lint:progress-log: fails when the state shards change without regenerating the dashboard", () => {
  const root = progressFixture([], [
    { id: "feat-001", name: "First", state: "planned" },
  ]);
  try {
    write(root, ".harness/state/feat-001.json", `${JSON.stringify({ state: "passing", evidence: "new evidence" }, null, 2)}\n`);
    const result = run(root, "lint:progress-log");
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /is out of date/);
    assert.match(result.stderr, /progress-update/);
  } finally {
    cleanup(root);
  }
});

test("lint:progress-log: a dashboard checked out with CRLF is current, and a stale one still fails", () => {
  const root = progressFixture([{ number: 1, date: "2026-10-01" }], [{ id: "feat-001", name: "First", state: "planned" }]);
  try {
    const crlf = readFileSync(path.join(root, "PROGRESS.md"), "utf8").replace(/\n/g, "\r\n");
    write(root, "PROGRESS.md", crlf);
    const current = run(root, "lint:progress-log");
    assert.equal(current.exit, 0, current.output);
    write(root, ".harness/state/feat-001.json", `${JSON.stringify({ state: "passing", evidence: "new evidence" }, null, 2)}\n`);
    assert.match(run(root, "lint:progress-log").stderr, /is out of date/);
  } finally {
    cleanup(root);
  }
});

test("progress-update: the dashboard keeps the line endings the file starts with", () => {
  const root = progressFixture([{ number: 1, date: "2026-10-01" }], [{ id: "feat-001", name: "First", state: "planned" }]);
  const dashboard = () => readFileSync(path.join(root, "PROGRESS.md"), "utf8");
  const update = () => {
    const result = run(root, "progress-update");
    assert.equal(result.exit, 0, result.output);
    return dashboard();
  };
  try {
    const lf = dashboard();
    const crlf = lf.replace(/\n/g, "\r\n");
    write(root, "PROGRESS.md", crlf);
    assert.equal(update(), crlf, "a current CRLF file is not rewritten");
    // Older versions wrote the generated block with LF into a CRLF file.
    const [before, rest] = lf.split("<!-- BEGIN GENERATED PROGRESS -->");
    write(root, "PROGRESS.md", `${before.replace(/\n/g, "\r\n")}<!-- BEGIN GENERATED PROGRESS -->${rest}`);
    assert.equal(run(root, "lint:progress-log").exit, 0, "a mixed file is current");
    assert.doesNotMatch(update().split("<!-- END GENERATED PROGRESS -->")[0], /[^\r]\n/, "its block becomes CRLF");
    write(root, "PROGRESS.md", crlf);
    write(root, ".harness/state/feat-001.json", `${JSON.stringify({ state: "passing", evidence: "new evidence" }, null, 2)}\n`);
    const refreshed = update();
    assert.match(refreshed, /new evidence/);
    assert.doesNotMatch(refreshed, /[^\r]\n/, "a stale CRLF file stays CRLF");
    const stray = refreshed.replace(/\r\n/g, "\n").replace(/\n$/, "\r\n");
    write(root, "PROGRESS.md", stray);
    assert.equal(update(), stray, "one stray CRLF does not convert an LF file");
  } finally {
    cleanup(root);
  }
});

test("progress-update: regenerates feature state and session index from their sources", () => {
  const root = progressFixture([
    { number: 1, date: "2026-10-01" },
  ], [
    { id: "feat-001", name: "First", state: "passing", evidence: "verified" },
  ]);
  try {
    write(root, ".harness/state/feat-001.json", `${JSON.stringify({ state: "blocked", evidence: "blocked evidence" }, null, 2)}\n`);
    const update = run(root, "progress-update");
    assert.equal(update.exit, 0, update.output);
    const lint = run(root, "lint:progress-log");
    assert.equal(lint.exit, 0, lint.output);
    const dashboard = readFileSync(path.join(root, "PROGRESS.md"), "utf8");
    assert.match(dashboard, /Failing\/blocked features: feat-001 — First/);
    assert.match(dashboard, /Last evidence: feat-001 — First — blocked evidence/);
  } finally {
    cleanup(root);
  }
});

test("lint:progress-log: fails when the session filename and heading disagree", () => {
  const root = progressFixture([
    { number: 1, date: "2026-10-01", heading: "### Session 001 — 2026-10-02 — Wrong date" },
  ], [], { generate: false });
  try {
    const result = run(root, "lint:progress-log");
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /must start with a matching/);
  } finally {
    cleanup(root);
  }
});

test("progress-new: writes the next note with the exact heading and sections, and lint's progress check passes right after (feat-036)", () => {
  const root = progressFixture([], [{ id: "feat-001", name: "First", state: "planned" }]);
  try {
    const first = run(root, "progress-new", ["Greeting", "feature"]);
    assert.equal(first.exit, 0, first.output);
    const date = todayLocal();
    const note = readFileSync(path.join(root, "progress", `001-${date}.md`), "utf8");
    assert.equal(note.split("\n")[0], `### Session 001 — ${date} — Greeting feature`);
    for (const section of ["Goal", "Sprint contract", "Completed", "Verification run", "Files or artifacts updated", "Known risk or unresolved issue", "Next best step"]) {
      assert.match(note, new RegExp(`^- ${section}: `, "m"), section);
    }
    // The contract is the declaration: the note says so instead of asking for it again (feat-082).
    assert.match(note, /^- Sprint contract: .*approved declaration and recorded clarifications/m);
    const lint = run(root, "lint:progress-log");
    assert.equal(lint.exit, 0, lint.output);
    assert.match(lint.output, /Progress dashboard is current \(1 session\)/);

    assert.equal(run(root, "progress-new", ["Second"]).exit, 0);
    assert.ok(existsSync(path.join(root, "progress", `002-${date}.md`)), "numbers continue");
  } finally {
    cleanup(root);
  }
});

// ---- feat-042 (D-053): every caught mistake becomes a check ----------------

// Session notes 001..n with the given "Mistakes caught" text (null leaves the line out), a rule
// file declaring arch-001, and a regenerated dashboard.
function mistakesFixture(sections) {
  const root = progressFixture([], []);
  write(root, ".harness/arch-rules.json", `${JSON.stringify({ rules: [{ id: "arch-001" }] })}\n`);
  sections.forEach((section, index) => {
    const number = String(index + 1).padStart(3, "0");
    const body = section === null ? "" : `- Mistakes caught:${section}\n`;
    write(root, `progress/${number}-2026-10-01.md`, `### Session ${number} — 2026-10-01 — S\n\n- Goal: g\n${body}- Next best step: n\n`);
  });
  const update = run(root, "progress-update");
  assert.equal(update.exit, 0, update.output);
  return root;
}

test("progress-new: the skeleton has a Mistakes caught section, and lint still passes right after (feat-042)", () => {
  const root = progressFixture([], []);
  try {
    assert.equal(run(root, "progress-new", ["One"]).exit, 0);
    const note = readFileSync(path.join(root, "progress", `001-${todayLocal()}.md`), "utf8");
    assert.match(note, /^- Files or artifacts updated: \n- Mistakes caught: \n- Skills used: none\n- Known risk or unresolved issue: /m);
    const lint = run(root, "lint:progress-log");
    assert.equal(lint.exit, 0, lint.output);
  } finally {
    cleanup(root);
  }
});

test("lint:progress-log: accepts none and each of the four forms, inline or nested (feat-042)", () => {
  const root = mistakesFixture([
    " none",
    " Skipped the quality doc → rule: arch-001",
    "\n  - Off-by-one in add → test: add handles zero\n  - Debug print left in -> lint: no-console\n  - Misread the spec → no check possible: a judgment call, not a pattern",
  ]);
  try {
    const lint = run(root, "lint:progress-log");
    assert.equal(lint.exit, 0, lint.output);
    assert.match(lint.output, /Session notes record what each caught mistake became/);
  } finally {
    cleanup(root);
  }
});

test("lint:progress-log: fails an entry with no check, an undeclared rule, or a later note without the section (feat-042)", () => {
  const root = mistakesFixture([
    null,
    "\n  - Forgot to rerun the tests\n  - Banned call slipped in → rule: arch-999\n  - Wrong layer → test: ",
    null,
  ]);
  try {
    const lint = run(root, "lint:progress-log");
    assert.equal(lint.exit, 1, lint.output);
    assert.doesNotMatch(lint.stderr, /001-2026-10-01/, "notes before the first section are not checked");
    assert.match(lint.stderr, /002-2026-10-01\.md: "Forgot to rerun the tests" does not say what it became/);
    assert.match(lint.stderr, /names rule arch-999, which is not in \.harness\/arch-rules\.json/);
    assert.match(lint.stderr, /"Wrong layer → test:" does not say what it became/);
    assert.match(lint.stderr, /003-2026-10-01\.md has no "- Mistakes caught:" line/);
  } finally {
    cleanup(root);
  }
});

test("clean-state-check: fails while the latest note leaves Mistakes caught blank (feat-042)", () => {
  const root = mistakesFixture([" none", ""]);
  try {
    const blank = run(root, "clean-state-check", [], { DEBUG_SCAN_PATHS: "" });
    assert.match(blank.output, /\[FAIL\] progress\/002-2026-10-01\.md leaves "- Mistakes caught:" blank/);
    assert.equal(run(root, "lint:progress-log").exit, 0, "a blank section still passes lint");
    write(root, "progress/002-2026-10-01.md", "### Session 002 — 2026-10-01 — S\n\n- Mistakes caught: none\n");
    assert.equal(run(root, "progress-update").exit, 0);
    const filled = run(root, "clean-state-check", [], { DEBUG_SCAN_PATHS: "" });
    assert.match(filled.output, /\[PASS\] progress\/002-2026-10-01\.md records the mistakes caught this session/);
  } finally {
    cleanup(root);
  }
});

test("progress-new: refuses a blank or multi-line title, and never overwrites a note (feat-036)", () => {
  const root = progressFixture([], []);
  try {
    assert.match(run(root, "progress-new").stderr, /usage: node scripts\/framework-check\.mjs progress-new/);
    assert.match(run(root, "progress-new", ["two\nlines"]).stderr, /one-line session title/);
    const date = todayLocal();
    write(root, `progress/001-${date}.md`, `### Session 001 — ${date} — Mine\n\n- Goal: kept\n`);
    // A second note today with number 001 would collide only if the index thought 001 was free.
    const again = run(root, "progress-new", ["Next"]);
    assert.equal(again.exit, 0, again.output);
    assert.equal(readFileSync(path.join(root, "progress", `001-${date}.md`), "utf8"), `### Session 001 — ${date} — Mine\n\n- Goal: kept\n`);
    assert.ok(existsSync(path.join(root, "progress", `002-${date}.md`)));
  } finally {
    cleanup(root);
  }
});

test("progress lint: a hand-written '# Session' heading fails with the exact heading and the progress-new hint (feat-036)", () => {
  const root = progressFixture([{ number: 1, date: "2026-10-01", heading: "# Session 001 - 2026-10-01" }], [], { generate: false });
  try {
    const result = run(root, "lint:progress-log");
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /must start with a matching "### Session 001 — 2026-10-01" heading/);
    assert.match(result.stderr, /progress-new "<title>" writes a new note with the right heading/);
  } finally {
    cleanup(root);
  }
});

// ---- feat-037 (D-048): the start-of-session brief -------------------------

test("brief: names the active feature, what can start, what waits, stale evidence and the last session's risk and next step (feat-037)", () => {
  const staleEvidence = JSON.stringify({ summary: "s", commit: "abc1234", bound: true, checksHash: "0000000000000000", layers: [] });
  const root = gitFeatureFixture([
    { id: "feat-001", name: "Base", behavior: "b", verification: "v", dependencies: [], layers: [{ label: "L", cmd: "node -e 0", repair: "r" }], state: "passing", evidence: staleEvidence },
    { id: "feat-002", name: "Doing", behavior: "the thing being built", verification: "v", dependencies: [], layers: [{ label: "L", cmd: "node --test app/doing.test.mjs", repair: "r" }], state: "active" },
    { id: "feat-003", name: "Free", behavior: "b", verification: "v", dependencies: [], layers: [] },
    { id: "feat-004", name: "After", behavior: "b", verification: "v", dependencies: ["feat-002"], layers: [] },
    { id: "feat-005", name: "OnStale", behavior: "b", verification: "v", dependencies: ["feat-001"], layers: [] },
    { id: "feat-006", name: "Stuck", behavior: "b", verification: "v", dependencies: [], layers: [], state: "blocked" },
  ]);
  try {
    write(root, "progress/001-2026-11-01.md", "### Session 001 — 2026-11-01 — First\n\n- Goal: g\n- Known risk or unresolved issue: flaky network test\n- Next best step: finish feat-002\n");
    write(root, "session-handoff.md", "# Session Handoff\n");
    spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "add", "-A"], { cwd: root });
    spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "notes"], { cwd: root });
    const result = run(root, "brief");
    assert.equal(result.exit, 0, result.output);
    const out = result.stdout;
    assert.match(out, /^Features: 6 \(1 passing, 1 active, 3 planned, 1 blocked\)$/m);
    assert.match(out, /^Active: feat-002 — Doing$/m);
    assert.match(out, /behavior: the thing being built/);
    assert.match(out, /layers: node --test app\/doing\.test\.mjs/);
    assert.match(out, /^Can start next: feat-003 Free$/m, "feat-004 waits on an active feature, feat-005 on stale evidence");
    assert.match(out, /^Waiting on dependencies: feat-004 \(needs feat-002\); feat-005 \(needs feat-001\)$/m);
    assert.match(out, /^Blocked: feat-006$/m);
    assert.match(out, /^Stale evidence .*: feat-001$/m);
    assert.match(out, /^Last session: Session 001 — 2026-11-01 — First$/m);
    assert.match(out, /known risk: flaky network test/);
    assert.match(out, /next step: finish feat-002/);
    assert.match(out, /session-handoff\.md last changed \d{4}-\d{2}-\d{2}/);
    assert.ok(out.length < 2048, `brief stays short (${out.length} bytes)`);
  } finally {
    cleanup(root);
  }
});

test("brief: works with no git, no progress notes and no features, and flags a handoff older than the latest note (feat-037)", () => {
  const bare = fixture();
  write(bare, "feature_list.json", '{ "features": [] }\n');
  const dated = gitFeatureFixture([]);
  try {
    const result = run(bare, "brief");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /Features: 0 \(\)/);
    assert.match(result.stdout, /Active: none/);

    write(dated, "session-handoff.md", "# Handoff\n");
    const env = { ...process.env, GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z", GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z" };
    spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "add", "-A"], { cwd: dated });
    spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "old handoff"], { cwd: dated, env });
    write(dated, "progress/001-2026-11-01.md", "### Session 001 — 2026-11-01 — Later\n\n- Next best step: x\n");
    assert.match(run(dated, "brief").stdout, /session-handoff\.md last changed 2026-01-01 — older than the latest session note/);
  } finally {
    cleanup(bare);
    cleanup(dated);
  }
});

test("session-trace: files_modified includes staged-only changes (#124)", () => {
  const root = fixture();
  try {
    git(root, "init", "-q");
    git(root, "config", "user.email", "test@example.com");
    git(root, "config", "user.name", "Test");
    write(root, "a.txt", "1\n");
    commitAll(root, "base");
    write(root, "a.txt", "2\n");
    git(root, "add", "a.txt");
    assert.equal(run(root, "session-trace", ["start"]).exit, 0);
    const ended = run(root, "session-trace", ["end"]);
    assert.equal(ended.exit, 0, ended.output);
    const traces = readdirSync(path.join(root, ".harness", "traces")).filter((name) => name.endsWith(".json"));
    const recorded = traces.map((name) => JSON.parse(readFileSync(path.join(root, ".harness", "traces", name), "utf8")));
    assert.ok(recorded.some((trace) => (trace.files_modified ?? []).includes("a.txt")), JSON.stringify(recorded));
  } finally {
    cleanup(root);
  }
});

test("brief: reports an open pull request for the current branch, and nothing on the default branch or without gh (feat-067)", () => {
  const repo = prFixture();
  try {
    let result = run(repo.root, "brief", [], repo.env);
    assert.doesNotMatch(result.stdout, /Pull request already open/, "no pull request yet");
    assert.equal(run(repo.root, "pr", [], repo.env).exit, 0);
    result = run(repo.root, "brief", [], repo.env);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /^Pull request already open for feat\/x: https:\/\/example\.test\/pull\/7 — .*npm run next/m);
    result = run(repo.root, "brief", [], { ...repo.env, GH_BIN: "no-such-gh-binary-for-tests" });
    assert.equal(result.exit, 0, result.output);
    assert.doesNotMatch(result.stdout, /Pull request already open/);
    git(repo.root, "checkout", "-q", "master");
    const calls = repo.calls().length;
    result = run(repo.root, "brief", [], repo.env);
    assert.doesNotMatch(result.stdout, /Pull request already open/);
    assert.equal(repo.calls().length, calls, "the default branch never asks gh");
  } finally {
    repo.done();
  }
});

test("brief: no origin, detached HEAD, a failing, garbled or hung gh print no pull-request line (feat-067)", () => {
  const repo = prFixture();
  try {
    const stub = (body) => { write(repo.root, "gh-odd.mjs", body); return { ...repo.env, GH_BIN: path.join(repo.root, "gh-odd.mjs") }; };
    for (const [label, body, maxMs] of [
      ["failing", "process.stderr.write('HTTP 502'); process.exit(1);\n", 30000],
      ["garbled", "process.stdout.write('not json'); process.exit(0);\n", 30000],
      ["hung", "setTimeout(() => {}, 60000);\n", 20000],
    ]) {
      const started = Date.now();
      const result = run(repo.root, "brief", [], stub(body));
      assert.equal(result.exit, 0, `${label}: ${result.output}`);
      assert.match(result.stdout, /^Autonomy /m, `${label}: the brief went on`);
      assert.doesNotMatch(result.stdout, /Pull request already open/, label);
      assert.ok(Date.now() - started < maxMs, `${label}: took ${Date.now() - started}ms`);
    }
    assert.equal(run(repo.root, "pr", [], repo.env).exit, 0, "a pull request is open from here on");
    git(repo.root, "remote", "remove", "origin");
    let calls = repo.calls().length;
    assert.doesNotMatch(run(repo.root, "brief", [], repo.env).stdout, /Pull request already open/, "no origin");
    assert.equal(repo.calls().length, calls, "no origin never asks gh");
    git(repo.root, "checkout", "-q", "--detach");
    calls = repo.calls().length;
    assert.doesNotMatch(run(repo.root, "brief", [], repo.env).stdout, /Pull request already open/, "detached HEAD");
    assert.equal(repo.calls().length, calls, "detached HEAD never asks gh");
    write(repo.root, "feature_list.json", `${JSON.stringify({ features: PLAN({ "feat-001": ["planned"] }).map(({ state, ...feature }) => feature) })}\n`);
    const next = run(repo.root, "next");
    assert.match(next.stdout, /Work on feat-001 — Name feat-001 .*only on that feature\. Read AGENTS\.md/);
    assert.doesNotMatch(next.stdout, /branch from/, "no branch to name on a detached HEAD");
  } finally {
    repo.done();
  }
});
