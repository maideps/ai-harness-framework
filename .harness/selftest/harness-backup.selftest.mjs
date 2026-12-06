import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  createBackup,
  listBackups,
  pinBackup,
  resolveBackupId,
  restoreBackup,
} from "../../scripts/harness-backup.mjs";

function write(root, rel, content) {
  const dest = path.join(root, rel);
  mkdirSync(path.dirname(dest), { recursive: true });
  writeFileSync(dest, content, "utf8");
}

// Two directories standing in for "the harness's source tree" and "the
// adopter repo being upgraded" — createBackup/restoreBackup only ever touch
// the adopter side; the harness side is read-only (it's what a real upgrade
// would copy from).
function harnessFixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), "cw-backup-harness-"));
  write(root, "AGENTS.md", "harness AGENTS.md v2\n");
  write(root, "scripts/framework-check.mjs", "// v2 runner\n");
  write(root, "scripts/nested/helper.mjs", "// v2 helper\n");
  return root;
}

function adopterFixture() {
  return mkdtempSync(path.join(os.tmpdir(), "cw-backup-adopter-"));
}

function cleanup(...roots) {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
}

const SURFACES = ["AGENTS.md", "scripts/"];

test("createBackup: snapshots existing files and records existed=false for files that don't exist yet", () => {
  const harnessRoot = harnessFixture();
  const root = adopterFixture();
  write(root, "AGENTS.md", "adopter's current AGENTS.md v1\n");
  // No scripts/ directory at all on the adopter side yet.
  try {
    const result = createBackup(root, SURFACES, harnessRoot);
    assert.equal(result.skipped, false);
    assert.equal(result.fileCount, 1, "only AGENTS.md existed on the adopter side");

    const backups = listBackups(root);
    assert.equal(backups.length, 1);
    const manifest = backups[0];
    const agents = manifest.files.find((f) => f.path === "AGENTS.md");
    assert.equal(agents.existed, true);
    const helper = manifest.files.find((f) => f.path === "scripts/nested/helper.mjs");
    assert.equal(helper.existed, false, "files absent on the adopter side are recorded, not skipped");
  } finally {
    cleanup(harnessRoot, root);
  }
});

test("createBackup: dedups against the most recent backup when nothing changed", () => {
  const harnessRoot = harnessFixture();
  const root = adopterFixture();
  write(root, "AGENTS.md", "unchanged content\n");
  try {
    const first = createBackup(root, SURFACES, harnessRoot);
    assert.equal(first.skipped, false);
    const second = createBackup(root, SURFACES, harnessRoot);
    assert.equal(second.skipped, true);
    assert.equal(second.id, first.id);
    assert.equal(listBackups(root).length, 1, "no redundant backup was created");
  } finally {
    cleanup(harnessRoot, root);
  }
});

test("createBackup: does not dedup once the adopter-side content actually changes", () => {
  const harnessRoot = harnessFixture();
  const root = adopterFixture();
  write(root, "AGENTS.md", "version 1\n");
  try {
    createBackup(root, SURFACES, harnessRoot);
    write(root, "AGENTS.md", "version 2\n");
    const second = createBackup(root, SURFACES, harnessRoot);
    assert.equal(second.skipped, false);
    assert.equal(listBackups(root).length, 2);
  } finally {
    cleanup(harnessRoot, root);
  }
});

test("createBackup: backups created back-to-back always get distinct, correctly ordered ids", () => {
  const harnessRoot = harnessFixture();
  const root = adopterFixture();
  try {
    const ids = [];
    for (let i = 0; i < 20; i++) {
      write(root, "AGENTS.md", `version ${i}\n`);
      const result = createBackup(root, SURFACES, harnessRoot);
      assert.equal(result.skipped, false);
      ids.push(result.id);
    }
    assert.equal(new Set(ids).size, ids.length, "every backup id is unique, even within one millisecond");
    assert.equal(listBackups(root)[0].id, ids[ids.length - 1], "the newest backup sorts first");
    assert.equal(resolveBackupId(root, "latest"), ids[ids.length - 1], "'latest' resolves to the newest backup");
  } finally {
    cleanup(harnessRoot, root);
  }
});

test("restoreBackup: writes back content for files that existed, removes files that didn't", () => {
  const harnessRoot = harnessFixture();
  const root = adopterFixture();
  write(root, "AGENTS.md", "pre-upgrade corrupted content\n");
  try {
    const backup = createBackup(root, SURFACES, harnessRoot);
    // Simulate the upgrade itself: overwrite AGENTS.md, create the scripts/
    // tree that didn't exist on the adopter side before.
    write(root, "AGENTS.md", "harness AGENTS.md v2\n");
    write(root, "scripts/framework-check.mjs", "// v2 runner\n");
    write(root, "scripts/nested/helper.mjs", "// v2 helper\n");

    const result = restoreBackup(root, backup.id);
    assert.equal(result.restored, 1, "AGENTS.md existed before — restored");
    assert.equal(result.removed, 2, "scripts/ files did not exist before — removed");
    assert.equal(readFileSync(path.join(root, "AGENTS.md"), "utf8"), "pre-upgrade corrupted content\n");
    assert.ok(!existsSync(path.join(root, "scripts", "framework-check.mjs")));
    assert.ok(!existsSync(path.join(root, "scripts", "nested", "helper.mjs")));
  } finally {
    cleanup(harnessRoot, root);
  }
});

test("restoreBackup: 'latest' resolves to the most recent backup", () => {
  const harnessRoot = harnessFixture();
  const root = adopterFixture();
  write(root, "AGENTS.md", "version 1\n");
  try {
    createBackup(root, SURFACES, harnessRoot);
    write(root, "AGENTS.md", "version 2\n");
    const second = createBackup(root, SURFACES, harnessRoot);
    write(root, "AGENTS.md", "version 3 (current)\n");

    const result = restoreBackup(root, "latest");
    assert.equal(result.id, second.id);
    assert.equal(readFileSync(path.join(root, "AGENTS.md"), "utf8"), "version 2\n");
  } finally {
    cleanup(harnessRoot, root);
  }
});

test("restoreBackup: throws a clear error for an unknown backup id", () => {
  const root = adopterFixture();
  try {
    assert.throws(() => restoreBackup(root, "does-not-exist"), /backup does-not-exist not found/);
  } finally {
    cleanup(root);
  }
});

test("pinBackup / pruneBackups: keeps the 5 most recent unpinned backups, a pinned one survives regardless of age", () => {
  const harnessRoot = harnessFixture();
  const root = adopterFixture();
  try {
    // createBackup prunes on every call, so a backup can only be rescued by
    // pinning it before it ages out of the retention window — not
    // retroactively once later backups have already pushed it out.
    write(root, "AGENTS.md", "version 0\n");
    const first = createBackup(root, SURFACES, harnessRoot);
    pinBackup(root, first.id, true);

    const laterIds = [];
    for (let i = 1; i < 7; i++) {
      write(root, "AGENTS.md", `version ${i}\n`);
      const result = createBackup(root, SURFACES, harnessRoot);
      laterIds.push(result.id);
    }

    const remaining = listBackups(root).map((backup) => backup.id);
    assert.equal(remaining.length, 6, "5 unpinned kept + 1 pinned surviving outside that window");
    assert.ok(remaining.includes(first.id), "pinned backup survives pruning even though it's the oldest");
    assert.ok(!remaining.includes(laterIds[0]), "oldest unpinned backup beyond the keep-5 window is pruned");
    for (const id of laterIds.slice(1)) {
      assert.ok(remaining.includes(id), `recent unpinned backup ${id} should survive`);
    }
  } finally {
    cleanup(harnessRoot, root);
  }
});

test("pinBackup: throws a clear error for an unknown backup id", () => {
  const root = adopterFixture();
  try {
    assert.throws(() => pinBackup(root, "does-not-exist", true), /backup does-not-exist not found/);
  } finally {
    cleanup(root);
  }
});

// #127: "pin .." resolved to .harness/manifest.json and rewrote it; "restore .." crashed.
test("pinBackup / restoreBackup: an id that is not a backup id never reaches a file outside the backups folder (#127)", () => {
  const root = adopterFixture();
  const manifest = `${JSON.stringify({ harness: "x" })}\n`;
  write(root, ".harness/manifest.json", manifest);
  try {
    for (const id of ["..", "../..", "../../x"]) {
      assert.throws(() => pinBackup(root, id, true), new RegExp(`backup ${id.replace(/\./g, "\\.")} not found`));
      assert.throws(() => restoreBackup(root, id), /not found/);
    }
    assert.equal(readFileSync(path.join(root, ".harness", "manifest.json"), "utf8"), manifest);
  } finally {
    cleanup(root);
  }
});

test("restoreBackup: refuses a backup that records a path outside the root, before writing anything (#127)", () => {
  const harnessRoot = harnessFixture();
  const parent = adopterFixture();
  const root = path.join(parent, "adopter");
  write(root, "AGENTS.md", "before\n");
  write(parent, "outside.txt", "not the adopter's\n");
  try {
    const backup = createBackup(root, SURFACES, harnessRoot);
    const manifestPath = path.join(root, ".harness", "backups", backup.id, "manifest.json");
    const recorded = JSON.parse(readFileSync(manifestPath, "utf8"));
    recorded.files.push({ path: "../outside.txt", existed: false, checksum: null });
    writeFileSync(manifestPath, JSON.stringify(recorded), "utf8");
    write(root, "AGENTS.md", "after\n");

    assert.throws(() => restoreBackup(root, backup.id), /outside/);
    assert.equal(readFileSync(path.join(parent, "outside.txt"), "utf8"), "not the adopter's\n");
    assert.equal(readFileSync(path.join(root, "AGENTS.md"), "utf8"), "after\n", "nothing is restored");
  } finally {
    cleanup(harnessRoot, parent);
  }
});

const BACKUP_CLI =path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "harness-backup.mjs");

// #126: harness-upgrade runs from the framework clone against another directory, so the
// commands must reach that directory's backups, not the current directory's.
test("harness-backup CLI: list, pin and restore act on the repo-dir argument, not the current directory (#126)", () => {
  const harnessRoot = harnessFixture();
  const root = adopterFixture();
  const elsewhere = adopterFixture();
  const cli = (...args) => spawnSync(process.execPath, [BACKUP_CLI, ...args], { cwd: elsewhere, encoding: "utf8" });
  write(root, "AGENTS.md", "before the upgrade\n");
  try {
    const backup = createBackup(root, SURFACES, harnessRoot);
    write(root, "AGENTS.md", "after the upgrade\n");
    assert.ok(cli("list", root).stdout.includes(backup.id));
    const pinned = cli("pin", backup.id, root);
    assert.equal(pinned.status, 0, pinned.stderr);
    assert.equal(listBackups(root)[0].pinned, true);
    const restored = cli("restore", backup.id, root);
    assert.equal(restored.status, 0, restored.stderr);
    assert.equal(readFileSync(path.join(root, "AGENTS.md"), "utf8"), "before the upgrade\n");
    assert.ok(!existsSync(path.join(elsewhere, ".harness")));
  } finally {
    cleanup(harnessRoot, root, elsewhere);
  }
});

// #145: the make mirrors must pass DIR= through the same way. make may not be installed (it
// is optional on Windows), so the test expands each target's recipe the way make would and
// runs it from the framework root, where make runs it.
const FRAMEWORK_ROOT = path.join(path.dirname(BACKUP_CLI), "..");

function makeRecipe(target, vars) {
  const lines = readFileSync(path.join(FRAMEWORK_ROOT, "Makefile"), "utf8").split(/\r?\n/);
  const recipe = lines[lines.indexOf(`${target}:`) + 1];
  assert.match(recipe ?? "", /^\t@node /, `${target} has a node recipe`);
  return recipe.trim().replace(/^@/, "").split(/\s+/)
    .map((token) => token.replace(/^\$\((\w+)\)$/, (_, name) => vars[name] ?? ""))
    .filter(Boolean);
}

test("make backup-list, backup-pin, backup-unpin and backup-restore act on DIR, not the current directory (#145)", () => {
  const harnessRoot = harnessFixture();
  const root = adopterFixture();
  const make = (target, vars) => {
    const [, ...args] = makeRecipe(target, vars);
    return spawnSync(process.execPath, args, { cwd: FRAMEWORK_ROOT, encoding: "utf8" });
  };
  write(root, "AGENTS.md", "before the upgrade\n");
  try {
    const backup = createBackup(root, SURFACES, harnessRoot);
    write(root, "AGENTS.md", "after the upgrade\n");
    assert.ok(make("backup-list", { DIR: root }).stdout.includes(backup.id), "list reads DIR's backups");
    assert.equal(make("backup-pin", { F: backup.id, DIR: root }).status, 0);
    assert.equal(listBackups(root)[0].pinned, true);
    assert.equal(make("backup-unpin", { F: backup.id, DIR: root }).status, 0);
    assert.equal(listBackups(root)[0].pinned, false);
    const restored = make("backup-restore", { F: backup.id, DIR: root });
    assert.equal(restored.status, 0, restored.stderr);
    assert.equal(readFileSync(path.join(root, "AGENTS.md"), "utf8"), "before the upgrade\n");
    assert.deepEqual(makeRecipe("backup-restore", { F: "latest" }).slice(-2), ["restore", "latest"], "without DIR it stays the current directory");
  } finally {
    cleanup(harnessRoot, root);
  }
});

test("listBackups: returns an empty array when no backups exist yet", () => {
  const root = adopterFixture();
  try {
    assert.deepEqual(listBackups(root), []);
  } finally {
    cleanup(root);
  }
});
