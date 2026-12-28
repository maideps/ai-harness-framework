import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { sweep } from "../../scripts/harness-sweep.mjs";
import { baseManifest, cleanup, manifestFixture, RUNNER, write } from "./framework-check-helpers.mjs";

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days) => new Date(Date.now() - days * DAY).toISOString();

function tracesFixture() {
  return mkdtempSync(path.join(os.tmpdir(), "cw-sweep-"));
}

function record(dir, name, content) {
  writeFileSync(path.join(dir, name), JSON.stringify(content), "utf8");
}

// #131: sweep(tracesDir) archived into <cwd>/.harness/traces/archive whatever directory it was given.
test("sweep: archives old closed and open records into <tracesDir>/archive, keeps recent ones (#131)", () => {
  const dir = tracesFixture();
  const closed = `sweep-closed-${path.basename(dir)}.json`;
  const open = `sweep-open-${path.basename(dir)}.json`;
  try {
    record(dir, closed, { session_start: daysAgo(61), session_end: daysAgo(60) });
    record(dir, open, { session_start: daysAgo(60) });
    record(dir, "recent.json", { session_start: daysAgo(2), session_end: daysAgo(1) });

    const report = sweep(dir, 30);
    assert.deepEqual(report.archived.sort(), [closed, open].sort());
    for (const name of [closed, open]) {
      assert.ok(existsSync(path.join(dir, "archive", name)), `${name} is in the given folder's archive`);
      assert.ok(!existsSync(path.join(".harness", "traces", "archive", name)), `${name} must not land under the current directory`);
    }
    assert.ok(existsSync(path.join(dir, "recent.json")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sweep: prunes only .tmp files older than the threshold, so a write in progress keeps its own (#131)", () => {
  const dir = tracesFixture();
  try {
    writeFileSync(path.join(dir, "fresh.json.tmp"), "{", "utf8");
    writeFileSync(path.join(dir, "stale.json.tmp"), "{", "utf8");
    const old = new Date(Date.now() - 60 * DAY);
    utimesSync(path.join(dir, "stale.json.tmp"), old, old);

    const report = sweep(dir, 30);
    assert.deepEqual(report.pruned, ["stale.json.tmp"]);
    assert.ok(existsSync(path.join(dir, "fresh.json.tmp")));
    assert.ok(!existsSync(path.join(dir, "stale.json.tmp")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// feat-082: how old the ratings are is part of the periodic sweep, and never fails it.
test("sweep: says how many features passed since the last rating, or that it cannot tell (feat-082)", () => {
  const root = manifestFixture(baseManifest({ instance: ["instance-file.txt", "docs/quality-document.md"] }), {
    extraTrackedFiles: { "docs/quality-document.md": "# Quality\n\n| Module | Tests |\n|---|---|\n| app/ | B |\n" },
  });
  try {
    cpSync(path.dirname(RUNNER), path.join(root, "scripts"), { recursive: true });
    const main = () => spawnSync(process.execPath, ["scripts/harness-sweep.mjs"], { cwd: root, encoding: "utf8" });
    const before = main();
    assert.match(before.stdout, /=== Quality Ratings ===\r?\n {2}Cannot tell how many features passed since the last rating: no git history here/);
    assert.equal(before.status, 0, before.stdout + before.stderr);
    for (const args of [["config", "user.email", "test@example.com"], ["config", "user.name", "Test"], ["commit", "-q", "-m", "base"]]) spawnSync("git", args, { cwd: root });
    write(root, "feature_list.json", '{"features":[{"id":"feat-001","name":"One"}]}\n');
    write(root, ".harness/state/feat-001.json", '{"state":"passing","evidence":"passed"}\n');
    const after = main();
    assert.match(after.stdout, /=== Quality Ratings ===\r?\n {2}1 feature passed the gate since .*: feat-001\r?\n/);
    assert.equal(after.status, 0, after.stdout + after.stderr);
  } finally {
    cleanup(root);
  }
});
