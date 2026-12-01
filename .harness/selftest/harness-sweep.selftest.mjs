import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { sweep } from "../../scripts/harness-sweep.mjs";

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
