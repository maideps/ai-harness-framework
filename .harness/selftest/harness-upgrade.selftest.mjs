import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

import {
  checkChainsWithoutArch,
  checkFullMigrationText,
  envNotIgnored,
  migrateLegacySelfTests,
  missingHarnessScripts,
  missingMakeTargets,
  planCheckFullMigration,
  planLegacySelfTests,
  upgrade,
} from "../../scripts/harness-upgrade.mjs";
import { restoreBackup } from "../../scripts/harness-backup.mjs";
import { adopt } from "../../scripts/create-harness.mjs";

// These tests also run inside adopters (.harness/selftest/ is CORE), where the harness root is the adopter
// itself: they compare against whatever harness root they run in, never against fixed content.
const HARNESS_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const harnessFile = (rel) => readFileSync(path.join(HARNESS_ROOT, rel), "utf8");

function tempDir() {
  return mkdtempSync(path.join(os.tmpdir(), "cw-harness-upgrade-"));
}

function write(root, rel, content) {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), content);
}

function adopter() {
  const root = tempDir();
  write(root, "package.json", `${JSON.stringify({ name: "adopter", scripts: {} }, null, 2)}\n`);
  // As an older harness shipped them.
  write(root, "tests/framework-check.test.mjs", "// tests from an older harness\n");
  write(root, "templates/ci.yml", "# an older CI skeleton\n");
  write(root, "templates/sprint-contract.md", "# Our own sprint contract\n");
  write(root, ".harness/manifest.json", `${JSON.stringify({
    harness: "old",
    version: "0.0.1",
    core: ["scripts/", "tests/"],
    instance: ["README.md"],
    templates: [],
    productRoots: ["app/", "web/"],
    featureIdPattern: "^ours-\\d+$",
  }, null, 2)}\n`);
  return root;
}

test("harness-upgrade: migrates a shipped self-test from any older release and keeps other adopter tests", () => {
  const root = adopter(); // its tests/framework-check.test.mjs is not the current release's content
  write(root, "tests/product.test.mjs", "// adopter product test\n");
  try {
    const report = upgrade(root);
    assert.ok(report.overwritten.includes(".harness/selftest/"), JSON.stringify(report.overwritten));
    assert.deepEqual(report.migrated, [{ from: "tests/framework-check.test.mjs", to: ".harness/selftest/framework-check.selftest.mjs" }]);
    assert.ok(!existsSync(path.join(root, "tests/framework-check.test.mjs")));
    assert.equal(
      readFileSync(path.join(root, ".harness/selftest/framework-check.selftest.mjs"), "utf8"),
      harnessFile(".harness/selftest/framework-check.selftest.mjs"),
    );
    assert.equal(readFileSync(path.join(root, "tests/product.test.mjs"), "utf8"), "// adopter product test\n");
    const manifest = JSON.parse(readFileSync(path.join(root, ".harness/manifest.json"), "utf8"));
    assert.ok(manifest.productRoots.includes("tests/"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("harness-upgrade: migrates only shipped names, and only from a harness whose CORE held tests/", () => {
  const root = adopter();
  const legacy = "// a test shipped by an older harness\n";
  write(root, "tests/framework-check.test.mjs", legacy);
  write(root, "tests/product.test.mjs", "// adopter product test\n");
  try {
    const planned = planLegacySelfTests(root);
    assert.deepEqual(planned, [{ from: "tests/framework-check.test.mjs", to: ".harness/selftest/framework-check.selftest.mjs" }]);
    migrateLegacySelfTests(root, planned);
    assert.ok(!existsSync(path.join(root, "tests/framework-check.test.mjs")));
    assert.equal(readFileSync(path.join(root, ".harness/selftest/framework-check.selftest.mjs"), "utf8"), legacy);
    assert.equal(readFileSync(path.join(root, "tests/product.test.mjs"), "utf8"), "// adopter product test\n");

    // Once tests/ is a product root, a same-named file there is the adopter's own.
    write(root, "tests/framework-check.test.mjs", "// adopter product test\n");
    const manifestPath = path.join(root, ".harness/manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.core = manifest.core.filter((surface) => surface !== "tests/");
    writeFileSync(manifestPath, JSON.stringify(manifest));
    assert.deepEqual(planLegacySelfTests(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// feat-029: frameworkRepository makes the test and e2e layers run the harness's own unit tests
// and adoption matrix; it must never reach an adopter through an upgrade.
test("harness-upgrade: never marks an adopter as the framework repository", () => {
  const root = adopter();
  try {
    upgrade(root);
    const theirs = JSON.parse(readFileSync(path.join(root, ".harness/manifest.json"), "utf8"));
    assert.ok(!("frameworkRepository" in theirs), JSON.stringify(theirs.frameworkRepository));
    assert.ok(!("singleNote" in theirs), JSON.stringify(theirs.singleNote)); // feat-081
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("harness-upgrade: refreshes template skeletons but keeps the customisable templates", () => {
  const root = adopter();
  try {
    upgrade(root);
    assert.equal(readFileSync(path.join(root, "templates/ci.yml"), "utf8"), harnessFile("templates/ci.yml"));
    assert.equal(readFileSync(path.join(root, "templates/sprint-contract.md"), "utf8"), "# Our own sprint contract\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("harness-upgrade: updates the manifest classification and keeps the adopter's own keys", () => {
  const root = adopter();
  try {
    const report = upgrade(root);
    const ours = JSON.parse(harnessFile(".harness/manifest.json"));
    const theirs = JSON.parse(readFileSync(path.join(root, ".harness/manifest.json"), "utf8"));
    for (const key of ["harness", "version", "core", "instance", "templates", "optionalComponents", "customizationPoints"]) {
      assert.deepEqual(theirs[key], ours[key], key);
    }
    assert.deepEqual(theirs.productRoots, ["app/", "web/", "tests/"]);
    assert.equal(theirs.featureIdPattern, "^ours-\\d+$");
    assert.ok(report.overwritten.some((surface) => surface.startsWith(".harness/manifest.json")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("harness-upgrade: creates missing instance files from templates, never overwrites, never optional ones", () => {
  const root = adopter();
  write(root, "LICENSE", "Copyright (c) Adopter\n");
  try {
    const report = upgrade(root);
    const manifest = JSON.parse(harnessFile(".harness/manifest.json"));
    const gitattributes = manifest.templates.find((entry) => entry.to === ".gitattributes");
    if (gitattributes && manifest.instance.includes(".gitattributes")) {
      assert.ok(report.created.includes(".gitattributes"), JSON.stringify(report.created));
      assert.equal(readFileSync(path.join(root, ".gitattributes"), "utf8"), harnessFile(gitattributes.from));
    }
    assert.equal(readFileSync(path.join(root, "LICENSE"), "utf8"), "Copyright (c) Adopter\n");
    assert.ok(!report.created.includes("LICENSE"));
    assert.ok(!report.created.some((file) => file.startsWith("repositories/")), JSON.stringify(report.created));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// #111: a missing instance file the adopter's manifest already declared was deleted on purpose.
test("harness-upgrade: creates only instance files new since the adopter's manifest, never LICENSE, and restore removes them (#111)", () => {
  const ours = JSON.parse(harnessFile(".harness/manifest.json"));
  const root = adopter(); // no LICENSE, and its manifest does not declare one
  const manifestPath = path.join(root, ".harness/manifest.json");
  const theirs = JSON.parse(readFileSync(manifestPath, "utf8"));
  theirs.instance = ["README.md", "docs/OBSERVABILITY.md"];
  theirs.templates = [{ from: "templates/nvmrc", to: ".nvmrc" }];
  writeFileSync(manifestPath, `${JSON.stringify(theirs, null, 2)}\n`);
  try {
    const report = upgrade(root);
    for (const file of ["LICENSE", ".nvmrc", "docs/OBSERVABILITY.md"]) {
      assert.ok(!report.created.includes(file), JSON.stringify(report.created));
      assert.ok(!existsSync(path.join(root, file)), `${file} must stay deleted`);
    }
    if (ours.instance.includes(".gitattributes") && ours.templates.some((entry) => entry.to === ".gitattributes")) {
      assert.ok(report.created.includes(".gitattributes"), "a file new since the adopter's manifest is still created");
    }
    assert.ok(report.created.length > 0, JSON.stringify(report.created));
    const backup = JSON.parse(readFileSync(path.join(root, ".harness", "backups", report.backup.id, "manifest.json"), "utf8"));
    for (const file of report.created) {
      assert.ok(backup.files.some((entry) => entry.path === file && entry.existed === false), `${file} is not in the backup as absent`);
    }
    restoreBackup(root, report.backup.id);
    for (const file of report.created) assert.ok(!existsSync(path.join(root, file)), `restore left ${file} in place`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---- feat-032 (D-043): --dry-run plans the upgrade and writes nothing -----

// Every file under root with its content, so a test can prove nothing changed.
function snapshotTree(root, rel = "") {
  const files = {};
  for (const entry of readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const relPath = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) Object.assign(files, snapshotTree(root, relPath));
    else files[relPath] = readFileSync(path.join(root, relPath), "utf8");
  }
  return files;
}

test("harness-upgrade --dry-run: writes nothing, takes no backup, and reports the plan a real run applies", () => {
  const root = adopter();
  write(root, ".claude/settings.json", "{}\n");
  try {
    const before = snapshotTree(root);
    const dry = upgrade(root, { dryRun: true });
    assert.deepEqual(snapshotTree(root), before, "a dry run must leave every file byte-identical");
    assert.ok(!existsSync(path.join(root, ".harness", "backups")), "a dry run takes no backup");
    assert.equal(dry.dryRun, true);
    assert.equal(dry.backup.reason, "dry run");
    assert.ok(dry.files.added.length > 0, "a bare adopter is missing framework files");
    assert.ok(dry.files.added.includes(".harness/selftest/framework-check.selftest.mjs"), JSON.stringify(dry.files.added));
    assert.deepEqual(dry.migrated, [{ from: "tests/framework-check.test.mjs", to: ".harness/selftest/framework-check.selftest.mjs" }]);

    const real = upgrade(root);
    assert.equal(real.dryRun, false);
    assert.deepEqual(real.files, dry.files);
    assert.deepEqual(real.created, dry.created);
    assert.deepEqual(real.overwritten, dry.overwritten);
    for (const file of [...dry.files.added, ...dry.files.updated]) {
      assert.ok(existsSync(path.join(root, file)), `the real run did not write ${file}`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("harness-upgrade: a second upgrade reports nothing to change, and an edited CORE file as an update", () => {
  const root = adopter();
  try {
    upgrade(root);
    const again = upgrade(root, { dryRun: true });
    assert.deepEqual(again.files.updated, []);
    assert.deepEqual(again.files.added, []);
    assert.ok(again.files.unchanged > 0);

    write(root, "scripts/framework-check.mjs", "// edited against policy\n");
    const edited = upgrade(root, { dryRun: true });
    assert.deepEqual(edited.files.updated, ["scripts/framework-check.mjs"]);
    // Line endings alone are not a change.
    write(root, "scripts/framework-check.mjs", harnessFile("scripts/framework-check.mjs").replace(/\r?\n/g, "\r\n"));
    assert.deepEqual(upgrade(root, { dryRun: true }).files.updated, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("harness-upgrade CLI: --dry-run prints the plan and writes nothing; an unknown option fails", () => {
  const root = adopter();
  const cli = (args) => spawnSync(process.execPath, [path.join(HARNESS_ROOT, "scripts", "harness-upgrade.mjs"), ...args], { encoding: "utf8" });
  try {
    const before = snapshotTree(root);
    const dry = cli([root, "--dry-run"]);
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /dry run: nothing was written/);
    assert.match(dry.stdout, /Framework-owned files: \d+ would change, \d+ would be added, \d+ unchanged/);
    assert.match(dry.stdout, /add {5}\.harness\/selftest\/framework-check\.selftest\.mjs/);
    assert.match(dry.stdout, /Would migrate legacy harness self-tests:/);
    assert.match(dry.stdout, /Nothing was written\. Apply with:/);
    assert.deepEqual(snapshotTree(root), before);

    const bad = cli([root, "--dryrun"]);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /unknown option --dryrun/);
    assert.deepEqual(snapshotTree(root), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("harness-upgrade: refuses a directory that does not exist or never adopted the harness, and writes nothing (#110)", () => {
  const parent = tempDir();
  const cli = (args) => spawnSync(process.execPath, [path.join(HARNESS_ROOT, "scripts", "harness-upgrade.mjs"), ...args], { encoding: "utf8" });
  try {
    const typo = path.join(parent, "typo-dir");
    const missing = cli([typo]);
    assert.equal(missing.status, 1, missing.stdout);
    assert.match(missing.stderr, /does not exist\. Adopt a project first with: node scripts\/create-harness\.mjs/);
    assert.ok(!existsSync(typo), "a typo must not become a directory full of framework files");

    const project = path.join(parent, "project");
    write(project, "AGENTS.md", "# Our own agent rules\n");
    for (const args of [[project], [project, "--dry-run"]]) {
      const result = cli(args);
      assert.equal(result.status, 1, result.stdout);
      assert.match(result.stderr, /has no \.harness\/manifest\.json, so it never adopted the harness\. Adopt a project first with: node scripts\/create-harness\.mjs/);
    }
    assert.deepEqual(snapshotTree(project), { "AGENTS.md": "# Our own agent rules\n" });
    assert.throws(() => upgrade(project), /never adopted the harness/);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

// #129: an unreadable adopter manifest skipped the classification refresh silently and the upgrade
// still reported success.
test("harness-upgrade: refuses an adopter whose manifest is not valid JSON, and writes nothing (#129)", () => {
  const root = tempDir();
  write(root, ".harness/manifest.json", "{ \"harness\": \"old\",\n");
  try {
    const before = snapshotTree(root);
    assert.throws(() => upgrade(root), /manifest\.json is not valid JSON/);
    assert.deepEqual(snapshotTree(root), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// feat-031 (D-042): older harnesses wrote .claude/settings.json as {}. That placeholder was
// never customised, so an upgrade replaces it; anything else is the adopter's.
test("harness-upgrade: replaces an untouched {} .claude/settings.json and reports it", () => {
  const manifest = JSON.parse(harnessFile(".harness/manifest.json"));
  const entry = manifest.templates.find((item) => item.to === ".claude/settings.json");
  if (!entry || !manifest.instance.includes(".claude/settings.json")) return; // a harness without the template
  for (const placeholder of ["{}\n", "{}", "  {}\r\n"]) {
    const root = adopter();
    write(root, ".claude/settings.json", placeholder);
    try {
      const report = upgrade(root);
      assert.ok(report.created.includes(".claude/settings.json"), JSON.stringify(report.created));
      assert.equal(readFileSync(path.join(root, ".claude/settings.json"), "utf8"), harnessFile(entry.from));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("harness-upgrade: never touches a customised .claude/settings.json", () => {
  const root = adopter();
  const own = `${JSON.stringify({ permissions: { deny: ["Read(./secrets/**)"] } }, null, 2)}\n`;
  write(root, ".claude/settings.json", own);
  try {
    const report = upgrade(root);
    assert.ok(!report.created.includes(".claude/settings.json"), JSON.stringify(report.created));
    assert.equal(readFileSync(path.join(root, ".claude/settings.json"), "utf8"), own);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("harness-upgrade: backfills .harness/trails/.gitkeep and .harness/reviews/.gitkeep so a fresh clone keeps the directories (#26, feat-066)", () => {
  const root = adopter();
  try {
    const report = upgrade(root);
    for (const folder of ["trails", "reviews"]) {
      assert.ok(report.created.includes(`.harness/${folder}/.gitkeep`), JSON.stringify(report.created));
      assert.equal(readFileSync(path.join(root, `.harness/${folder}/.gitkeep`), "utf8"), "");
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("harness-upgrade: leaves .harness/trails/ alone once it already holds real trail files", () => {
  const root = adopter();
  write(root, ".harness/trails/vcr-20260101T000000.json", "{}\n");
  try {
    const report = upgrade(root);
    assert.ok(!report.created.includes(".harness/trails/.gitkeep"), JSON.stringify(report.created));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("missingHarnessScripts: lists harness commands the adopter lacks, never its own variants", () => {
  const harness = tempDir();
  const root = tempDir();
  write(harness, "package.json", JSON.stringify({
    scripts: {
      lint: "node scripts/framework-check.mjs lint",
      "harness-docs": "node scripts/harness-docs.mjs",
      activate: "node scripts/framework-check.mjs activate",
      prepublishOnly: "npm run check",
    },
  }));
  const adopterPackage = `${JSON.stringify({ scripts: { lint: "node scripts/framework-check.mjs lint && eslint ." } }, null, 2)}\n`;
  write(root, "package.json", adopterPackage);
  try {
    assert.deepEqual(missingHarnessScripts(root, harness), [
      { name: "harness-docs", command: "node scripts/harness-docs.mjs" },
      { name: "activate", command: "node scripts/framework-check.mjs activate" },
    ]);
    assert.equal(readFileSync(path.join(root, "package.json"), "utf8"), adopterPackage);
  } finally {
    rmSync(harness, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

test("missingMakeTargets: gives each missing target with its help lines and recipe, never edits", () => {
  const harness = tempDir();
  const root = tempDir();
  write(harness, "Makefile", [
    ".PHONY: check activate",
    "",
    "## Full verification",
    "check:",
    "\t@node scripts/framework-check.mjs check",
    "",
    "## Activate a feature after its dependencies pass.",
    "## Usage: make activate F=<feature-id>",
    "activate:",
    "\t@node scripts/framework-check.mjs activate $(F)",
    "",
  ].join("\n"));
  const ours = "check:\n\t@npm run check\n";
  write(root, "Makefile", ours);
  try {
    assert.deepEqual(missingMakeTargets(root, harness), [
      {
        target: "activate",
        block: [
          "## Activate a feature after its dependencies pass.",
          "## Usage: make activate F=<feature-id>",
          "activate:",
          "\t@node scripts/framework-check.mjs activate $(F)",
        ].join("\n"),
      },
    ]);
    assert.equal(readFileSync(path.join(root, "Makefile"), "utf8"), ours);
  } finally {
    rmSync(harness, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

test("checkChainsWithoutArch: names a check script and make target that skip check-arch, never edits", () => {
  const root = tempDir();
  const pkg = `${JSON.stringify({ scripts: { check: "npm run lint && npm run test" } }, null, 2)}\n`;
  const makefile = "check: lint test\n\t@echo done\n\nlint:\n\t@npm run lint\n";
  write(root, "package.json", pkg);
  write(root, "Makefile", makefile);
  try {
    assert.deepEqual(checkChainsWithoutArch(root).map((item) => item.surface), ["package.json", "Makefile"]);
    assert.equal(readFileSync(path.join(root, "package.json"), "utf8"), pkg);
    assert.equal(readFileSync(path.join(root, "Makefile"), "utf8"), makefile);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("checkChainsWithoutArch: silent when both run check-arch, when make delegates to npm, or with no check", () => {
  const root = tempDir();
  try {
    write(root, "package.json", JSON.stringify({ scripts: { check: "npm run lint && npm run check-arch && npm run test" } }));
    write(root, "Makefile", "check: lint check-arch test\n\t@echo done\n");
    assert.deepEqual(checkChainsWithoutArch(root), []);
    write(root, "Makefile", "check:\r\n\t@npm run check\r\n");
    assert.deepEqual(checkChainsWithoutArch(root), []);
    write(root, "package.json", JSON.stringify({ scripts: { test: "node --test" } }));
    write(root, "Makefile", "test:\n\t@npm test\n");
    assert.deepEqual(checkChainsWithoutArch(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("missingHarnessScripts: nothing to report without a package.json", () => {
  const root = tempDir();
  try {
    assert.deepEqual(missingHarnessScripts(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("harness-upgrade: refreshes the shipped skills and never touches a project skill (feat-026)", () => {
  const root = adopter();
  try {
    write(root, "skills/verification/SKILL.md", "# verification skill from an older harness\n");
    write(root, "skills/our-deploy/SKILL.md", "# our own project skill\n");
    const report = upgrade(root);
    const shipped = JSON.parse(harnessFile(".harness/manifest.json")).shippedSkills;
    assert.ok(shipped.includes("verification"));
    assert.ok(shipped.includes("clarify"), "the clarify skill ships to adopters (feat-054)");
    assert.ok(report.overwritten.includes("skills/verification/"), JSON.stringify(report.overwritten));
    assert.ok(report.missingScripts.some(({ name }) => name === "clarify"), "an adopter without the clarify command is told to add it (feat-054)");
    assert.ok(report.missingScripts.some(({ name }) => name === "evidence-check"), "an adopter without the evidence-check command is told to add it (feat-055)");
    assert.ok(report.missingScripts.some(({ name }) => name === "check-full"), "an adopter without check-full is told to add it (feat-056)");
    assert.ok(report.missingScripts.some(({ name }) => name === "skill-usage"), "an adopter without skill-usage is told to add it (feat-059)");
    assert.ok(report.missingScripts.some(({ name }) => name === "skill"), "an adopter without the skill command is told to add it (feat-060)");
    assert.ok(report.missingScripts.some(({ name }) => name === "pr"), "an adopter without the pr command is told to add it (feat-065)");
    assert.ok(shipped.includes("shape"), "the shape skill ships to adopters (feat-068)");
    assert.ok(report.overwritten.includes("skills/shape/"), JSON.stringify(report.overwritten));
    assert.ok(report.missingScripts.some(({ name }) => name === "shape"), "an adopter without the shape command is told to add it (feat-068)");
    assert.ok(report.missingScripts.some(({ name }) => name === "context-cost"), "an adopter without the context-cost command is told to add it (feat-069)");
    for (const name of shipped) {
      assert.equal(readFileSync(path.join(root, "skills", name, "SKILL.md"), "utf8"), harnessFile(`skills/${name}/SKILL.md`));
    }
    assert.equal(readFileSync(path.join(root, "skills/our-deploy/SKILL.md"), "utf8"), "# our own project skill\n");
    assert.deepEqual(JSON.parse(readFileSync(path.join(root, ".harness/manifest.json"), "utf8")).shippedSkills, shipped);
    // The older copy is in the backup, as for every other surface the upgrade overwrites.
    const backup = readFileSync(path.join(root, ".harness", "backups", report.backup.id, "manifest.json"), "utf8");
    assert.match(backup, /skills\/verification\/SKILL\.md/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---- feat-061: new adopters ignore .env; upgrades report an adopter that does not ----

function gitAdopter(gitignore) {
  const root = adopter();
  if (gitignore !== null) write(root, ".gitignore", gitignore);
  spawnSync("git", ["init", "-q"], { cwd: root });
  return root;
}

test("harness-upgrade: reports, without failing or editing, an adopter whose git does not ignore .env (feat-061)", () => {
  const root = gitAdopter("node_modules/\n");
  try {
    const before = readFileSync(path.join(root, ".gitignore"), "utf8");
    const cli = spawnSync(process.execPath, [path.join(HARNESS_ROOT, "scripts", "harness-upgrade.mjs"), root], { encoding: "utf8" });
    assert.equal(cli.status, 0, `${cli.stdout}${cli.stderr}`);
    assert.match(cli.stdout, /Your \.gitignore does not ignore \.env/);
    for (const line of [".env", ".env.*", "!.env.example"]) assert.match(cli.stdout, new RegExp(`^    ${line.replace(/[.*!]/g, (c) => `\\${c}`)}$`, "m"));
    assert.equal(readFileSync(path.join(root, ".gitignore"), "utf8"), before, ".gitignore is adopter-owned and never edited");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("harness-upgrade: says nothing about .env once it is ignored, or outside git (feat-061)", () => {
  let root = gitAdopter("node_modules/\n.env\n");
  try {
    assert.equal(upgrade(root).envNotIgnored, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  root = adopter();
  try {
    assert.equal(envNotIgnored(root), false, "not a git repository: nothing to ask");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---- feat-062 (D-071): harness-upgrade moves a shipped check chain to check-full ----

const SHIPPED = "npm run lint && npm run check-arch && npm run typecheck && npm run test && npm run build && npm run e2e && npm run verify-all && npm run quality";

// An adopter whose package.json is written exactly as given (to check formatting survives).
function scriptsAdopter(packageJsonText) {
  const root = adopter();
  writeFileSync(path.join(root, "package.json"), packageJsonText, "utf8");
  return root;
}

const runUpgrade = (root, ...args) => {
  const result = spawnSync(process.execPath, [path.join(HARNESS_ROOT, "scripts", "harness-upgrade.mjs"), root, ...args], { encoding: "utf8" });
  return { exit: result.status ?? 1, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
};

for (const indent of [0, 4]) {
  test(`harness-upgrade --scripts-only: preview, apply and repeat on ${indent ? "indented" : "compact"} package.json (feat-078)`, () => {
    const pkg = { name: "app", scripts: { test: "node --test", check: indent ? SHIPPED : "npm test", local: "echo ok" }, private: true };
    const format = (data) => indent ? JSON.stringify(data, null, indent).replace(/\n/g, "\r\n") + "\r\n" : JSON.stringify(data);
    const root = scriptsAdopter(format(pkg));
    const makefile = "test lint:\n\t@echo custom $@\n\nlocal:\n\t@echo local\n";
    write(root, "Makefile", makefile);
    write(root, "AGENTS.md", "# App rules\n");
    write(root, "CLAUDE.md", "# App instructions\n");
    write(root, "scripts/framework-check.mjs", "// local runner\n");
    try {
      const before = snapshotTree(root);
      const scripts = missingHarnessScripts(root);
      const targets = missingMakeTargets(root);
      assert.ok(scripts.some(({ name }) => name === "check-full"));
      assert.ok(targets.some(({ target }) => target === "activate"));
      const dry = runUpgrade(root, "--scripts-only", "--dry-run");
      assert.equal(dry.exit, 0, dry.output);
      assert.match(dry.output, /Would add harness commands/);
      assert.match(dry.output, /Would add make targets/);
      assert.match(dry.output, /Apply with: .*--scripts-only/);
      assert.doesNotMatch(dry.output, /Would overwrite|--apply-scripts/);
      assert.deepEqual(snapshotTree(root), before);

      const real = runUpgrade(root, "--scripts-only");
      assert.equal(real.exit, 0, real.output);
      const additions = (output) => output.split(/\r?\n/).filter((line) => line.startsWith("    "));
      assert.deepEqual(additions(real.output), additions(dry.output));
      for (const { name, command } of scripts) pkg.scripts[name] = command;
      const after = snapshotTree(root);
      assert.equal(after["package.json"], format(pkg));
      assert.equal(after.Makefile, makefile + "\n" + targets.map(({ block }) => block).join("\n\n") + "\n");
      const project = Object.fromEntries(Object.entries(after).filter(([name]) => !name.startsWith(".harness/backups/")));
      assert.deepEqual(project, { ...before, "package.json": after["package.json"], Makefile: after.Makefile });
      const [backup] = readdirSync(path.join(root, ".harness/backups"));
      const saved = JSON.parse(after[`.harness/backups/${backup}/manifest.json`]);
      assert.deepEqual(saved.files.map(({ path }) => path).sort(), ["Makefile", "package.json"]);

      const repeat = runUpgrade(root, "--scripts-only");
      assert.equal(repeat.exit, 0, repeat.output);
      assert.doesNotMatch(repeat.output, /Added harness commands|Added make targets/);
      assert.deepEqual(snapshotTree(root), after);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("harness-upgrade --scripts-only: follow preview and restore from outside the checkout with a UTF-8 BOM (feat-078)", () => {
  const parent = tempDir();
  const root = path.join(parent, "my project");
  const original = '\uFEFF{"scripts":{"test":"node --test"}}\n';
  const run = (...args) => {
    const cli = spawnSync(process.execPath, args, { cwd: parent, encoding: "utf8" });
    assert.equal(cli.status, 0, cli.stderr);
    return cli.stdout;
  };
  try {
    write(root, "package.json", original);
    adopt(root, { skipExisting: true });
    const preview = run(path.join(HARNESS_ROOT, "scripts", "harness-upgrade.mjs"), "my project", "--scripts-only", "--dry-run");
    assert.match(preview, /Would add harness commands/);
    assert.equal(readFileSync(path.join(root, "package.json"), "utf8"), original);
    const [, script, target] = /Apply with: node "([^"]+)" "([^"]+)" --scripts-only/.exec(preview) ?? [];
    assert.ok(script && target, preview);
    const applied = run(script, target, "--scripts-only");
    const changed = readFileSync(path.join(root, "package.json"), "utf8");
    assert.ok(changed.startsWith('\uFEFF{"scripts":{"test":"node --test",'));
    assert.equal(JSON.parse(changed.slice(1)).scripts.activate, "node scripts/framework-check.mjs activate");
    assert.match(run(script, target, "--scripts-only"), /skipped \(no changes\)/);
    assert.equal(readFileSync(path.join(root, "package.json"), "utf8"), changed);
    const [, backup, id, dir] = /restore with: node "([^"]+)" restore (\S+) "([^"]+)"/.exec(applied) ?? [];
    assert.ok(backup && id && dir, applied);
    run(backup, "restore", id, dir);
    assert.equal(readFileSync(path.join(root, "package.json"), "utf8"), original);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("harness-upgrade --scripts-only: keeps spaced one-line JSON and continued Make rules (feat-078)", () => {
  const pkg = '{ "name": "app", "scripts": { "test": "echo }" } }\n';
  const root = scriptsAdopter(pkg);
  const makefile = "  app.zip \\\n  test:\n\t@echo local\n";
  write(root, "Makefile", makefile);
  try {
    const report = upgrade(root, { scriptsOnly: true });
    assert.ok(report.addedScripts.length > 0 && report.addedMakeTargets.length > 0);
    const text = readFileSync(path.join(root, "package.json"), "utf8");
    assert.ok(text.startsWith('{ "name": "app", "scripts": { "test": "echo }" '));
    assert.equal(JSON.parse(text).scripts.test, "echo }");
    assert.ok(!report.addedMakeTargets.some(({ target }) => target === "test"));
    assert.ok(readFileSync(path.join(root, "Makefile"), "utf8").startsWith(makefile));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("harness-upgrade --scripts-only: rejects a full upgrade and respects Make includes (feat-078)", () => {
  const root = scriptsAdopter('{"name":"app"}\n');
  write(root, "Makefile", "  include commands.mk\n");
  try {
    const before = snapshotTree(root);
    const mixed = runUpgrade(root, "--scripts-only", "--apply-scripts");
    assert.notEqual(mixed.exit, 0);
    assert.match(mixed.output, /--scripts-only.*--apply-scripts/);
    assert.deepEqual(snapshotTree(root), before);
    const report = upgrade(root, { scriptsOnly: true });
    assert.equal(report.targetsNotAdded, true);
    assert.equal(readFileSync(path.join(root, "Makefile"), "utf8"), before.Makefile);
    assert.deepEqual(missingHarnessScripts(root), []);
    restoreBackup(root, report.backup.id);
    assert.deepEqual(JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")), { name: "app" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("harness-upgrade --apply-scripts: moves a shipped chain to check-full, keeps everything else, backs up package.json (feat-062)", () => {
  const text = `{\n    "name": "adopter",\n    "scripts": {\n        "build": "tsc",\n        "check": ${JSON.stringify(SHIPPED)},\n        "zeta": "z"\n    },\n    "private": true\n}\n`;
  const root = scriptsAdopter(text);
  try {
    const result = runUpgrade(root, "--apply-scripts");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /moved your check chain to check-full/);
    const after = readFileSync(path.join(root, "package.json"), "utf8");
    // Since feat-074 --apply-scripts also adds the missing harness commands after the adopter's
    // own, so the check line is not the only change: the original keys, their order and the
    // four-space indentation are what must survive.
    assert.ok(
      after.startsWith(`{\n    "name": "adopter",\n    "scripts": {\n        "build": "tsc",\n        "check": "node scripts/framework-check.mjs check",\n        "check-full": ${JSON.stringify(SHIPPED)},\n        "zeta": "z",\n`),
      after,
    );
    assert.ok(after.endsWith(`    },\n    "private": true\n}\n`), after);
    const backups = readdirSync(path.join(root, ".harness", "backups"));
    assert.equal(backups.length, 1);
    const saved = gunzipSync(readFileSync(path.join(root, ".harness", "backups", backups[0], "files", "package.json.gz"))).toString("utf8");
    assert.equal(saved, text, "package.json was backed up before the edit");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("harness-upgrade: a customised check is never edited; the two lines are printed (feat-062)", () => {
  const text = `{\n  "name": "adopter",\n  "scripts": {\n    "check": "npm run lint && npm run test && pytest"\n  }\n}\n`;
  const root = scriptsAdopter(text);
  try {
    const result = runUpgrade(root, "--apply-scripts");
    assert.equal(result.exit, 0, result.output);
    // The added harness commands (feat-074) never include check-full while this migration applies.
    const scripts = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).scripts;
    assert.equal(scripts.check, "npm run lint && npm run test && pytest");
    assert.ok(!("check-full" in scripts), "check-full is left to the adopter");
    assert.match(result.output, /Your check is customised/);
    assert.match(result.output, /"check": "node scripts\/framework-check\.mjs check",/);
    assert.match(result.output, /"check-full": "npm run lint && npm run test && pytest",/);
    assert.doesNotMatch(result.output, /^    "check-full": "npm run lint && npm run check-arch/m, "no second, contradictory check-full suggestion");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("harness-upgrade: without --apply-scripts or with --dry-run nothing is written; check-full already there is left alone (feat-062)", () => {
  const text = `{\n  "scripts": {\n    "check": ${JSON.stringify(SHIPPED)}\n  }\n}\n`;
  let root = scriptsAdopter(text);
  try {
    let result = runUpgrade(root);
    assert.match(result.output, /rerun with --apply-scripts/);
    assert.equal(readFileSync(path.join(root, "package.json"), "utf8"), text);
    result = runUpgrade(root, "--dry-run", "--apply-scripts");
    assert.match(result.output, /would move your check chain to check-full/);
    assert.equal(readFileSync(path.join(root, "package.json"), "utf8"), text);
    result = runUpgrade(root, "--apply-scripts");
    assert.match(readFileSync(path.join(root, "package.json"), "utf8"), /"check-full": /);
    assert.match(
      readFileSync(path.join(root, "package.json"), "utf8"),
      /"check": "node scripts\/framework-check\.mjs check",\n {4}"check-full": "[^"]*quality",\n/,
      "check gains a comma; check-full keeps one, since the commands --apply-scripts adds follow it (feat-074)",
    );
    assert.doesNotThrow(() => JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  const done = `{\n  "scripts": {\n    "check": "node scripts/framework-check.mjs check",\n    "check-full": ${JSON.stringify(SHIPPED)}\n  }\n}\n`;
  root = scriptsAdopter(done);
  try {
    assert.equal(upgrade(root, { applyScripts: true }).checkFull, null);
    // The other missing commands are added (feat-074); check and check-full stay as they were.
    const scripts = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).scripts;
    assert.equal(scripts.check, "node scripts/framework-check.mjs check");
    assert.equal(scripts["check-full"], SHIPPED);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("checkFullMigrationText: keeps CRLF line endings; refuses a check it cannot find exactly (feat-062)", () => {
  const crlf = `{\r\n  "scripts": {\r\n    "check": ${JSON.stringify(SHIPPED)},\r\n    "x": "y"\r\n  }\r\n}\r\n`;
  const edited = checkFullMigrationText(crlf, SHIPPED);
  assert.ok(edited.includes(`    "check": "node scripts/framework-check.mjs check",\r\n    "check-full": ${JSON.stringify(SHIPPED)},\r\n`));
  assert.ok(!/[^\r]\n/.test(edited), "every line still ends in CRLF");
  assert.equal(checkFullMigrationText(`{"scripts":{"check":${JSON.stringify(SHIPPED)}}}`, SHIPPED), null, "a one-line file is not edited by guess");
  assert.equal(planCheckFullMigration(scriptsAdopterRoot()), null);
});

function scriptsAdopterRoot() {
  const root = adopter();
  writeFileSync(path.join(root, "package.json"), "{\n  \"scripts\": {}\n}\n", "utf8");
  return root;
}

test("harness-upgrade: the closing line says to run the full harness self-tests once (feat-063)", () => {
  const root = adopter();
  try {
    const cli = spawnSync(process.execPath, [path.join(HARNESS_ROOT, "scripts", "harness-upgrade.mjs"), root], { encoding: "utf8" });
    assert.equal(cli.status, 0, `${cli.stdout}${cli.stderr}`);
    assert.match(cli.stdout, /Verify the upgraded repo: node scripts\/framework-check\.mjs selftest --full/);
    assert.ok(existsSync(path.join(root, ".harness", "selftest", "environment.smoke.mjs")), "the smoke test ships with the self-tests");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// #126: the upgrade runs from the framework clone against another directory; the printed
// restore command looked in the clone's own backups and failed.
test("harness-upgrade: the printed restore command works from the harness root (#126)", () => {
  const root = adopter();
  write(root, "AGENTS.md", "# an older AGENTS.md\n");
  try {
    const cli = spawnSync(process.execPath, [path.join(HARNESS_ROOT, "scripts", "harness-upgrade.mjs"), root], { encoding: "utf8" });
    assert.equal(cli.status, 0, `${cli.stdout}${cli.stderr}`);
    const [, id, target] = /restore with: node scripts\/harness-backup\.mjs restore (\S+) "(.+)"\r?$/m.exec(cli.stdout) ?? [];
    assert.equal(target, root, cli.stdout);
    const restore = spawnSync(process.execPath, [path.join("scripts", "harness-backup.mjs"), "restore", id, target], { cwd: HARNESS_ROOT, encoding: "utf8" });
    assert.equal(restore.status, 0, `${restore.stdout}${restore.stderr}`);
    assert.equal(readFileSync(path.join(root, "AGENTS.md"), "utf8"), "# an older AGENTS.md\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// #125: run from an adopter that activated multi-repo, whose scripts/ holds verify-all, the upgrade
// added verify-all to every target, multi-repo or not.
test("harness-upgrade: an optional component's files reach only targets that already have them (#125)", () => {
  const parent = tempDir();
  const multi = path.join(parent, "multi");
  const plain = path.join(parent, "plain");
  const cli = () => spawnSync(process.execPath, [path.join(multi, "scripts", "harness-upgrade.mjs"), plain, "--dry-run"], { encoding: "utf8" });
  try {
    adopt(multi, { components: ["multi-repo"] });
    adopt(plain);
    const first = cli();
    assert.equal(first.status, 0, `${first.stdout}${first.stderr}`);
    assert.doesNotMatch(first.stdout, /scripts\/verify-all/);

    write(plain, "scripts/verify-all.mjs", "// an older verify-all\n");
    const second = cli();
    assert.equal(second.status, 0, `${second.stdout}${second.stderr}`);
    assert.match(second.stdout, /update {2}scripts\/verify-all\.mjs/);
    assert.doesNotMatch(second.stdout, /add {5}scripts\/verify-all\r?$/m);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("harness-upgrade: refreshes a stale wrapper for a shipped skill and leaves the adopter's own .claude/skills entries alone (feat-071)", () => {
  const root = tempDir();
  try {
    adopt(root);
    const shipped = JSON.parse(harnessFile(".harness/manifest.json")).shippedSkills.filter((name) => existsSync(path.join(HARNESS_ROOT, "skills", name)));
    const [first, second] = shipped;
    const wrapper = (name) => path.join(root, ".claude", "skills", name, "SKILL.md");
    const fresh = readFileSync(wrapper(first), "utf8");
    const stale = fresh.replace(/^description: .*$/m, 'description: "an older description"');
    writeFileSync(wrapper(first), stale);
    rmSync(path.join(root, ".claude", "skills", second), { recursive: true });
    const mine = "---\nname: mine\ndescription: our own Claude Code skill\n---\nOurs.\n";
    write(root, ".claude/skills/mine/SKILL.md", mine);
    // A project skill without a wrapper: the upgrade does not write it, it names skills-sync.
    write(root, "skills/local/SKILL.md", "---\nname: local\ndescription: Use when local.\n---\n# Local\n\n## When to Use\n\n- x\n");

    const dry = upgrade(root, { dryRun: true });
    assert.deepEqual(dry.skillWrappers.written.sort(), [`.claude/skills/${first}/SKILL.md`, `.claude/skills/${second}/SKILL.md`].sort());
    assert.equal(readFileSync(wrapper(first), "utf8"), stale, "a dry run writes nothing");

    const report = upgrade(root);
    assert.equal(readFileSync(wrapper(first), "utf8"), fresh);
    assert.equal(existsSync(wrapper(second)), true);
    assert.equal(readFileSync(path.join(root, ".claude", "skills", "mine", "SKILL.md"), "utf8"), mine);
    assert.equal(existsSync(path.join(root, ".claude", "skills", "local")), false);
    assert.equal(report.skillsSyncNeeded, true);
    assert.deepEqual(report.skillWrappers.clashes, []);

    // The backup holds the stale wrapper, and the one the upgrade added as absent.
    restoreBackup(root, report.backup.id);
    assert.equal(readFileSync(wrapper(first), "utf8"), stale);
    assert.equal(existsSync(wrapper(second)), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("harness-upgrade: a hand-written .claude/skills entry named like a shipped skill is kept and reported (feat-071)", () => {
  const root = tempDir();
  try {
    adopt(root);
    const [name] = JSON.parse(harnessFile(".harness/manifest.json")).shippedSkills;
    const mine = `---\nname: ${name}\ndescription: ours\n---\nOurs.\n`;
    write(root, `.claude/skills/${name}/SKILL.md`, mine);
    const report = upgrade(root);
    assert.deepEqual(report.skillWrappers.clashes, [`.claude/skills/${name}/SKILL.md`]);
    assert.equal(readFileSync(path.join(root, ".claude", "skills", name, "SKILL.md"), "utf8"), mine);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---- feat-074 (D-079): fixes found by upgrading a real adopter --------------------------

test("harness-upgrade: an instance entry the framework does not classify moves to productRoots; a missing one is dropped (feat-074)", () => {
  const root = adopter();
  const manifestPath = path.join(root, ".harness/manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  // skills/ours/ sits under the framework's core folder skills/: already classified, never moved.
  manifest.instance = ["README.md", "SECURITY.md", "GONE.md", "skills/ours/"];
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  write(root, "SECURITY.md", "# Our security policy\n");
  write(root, "skills/ours/SKILL.md", "# ours\n");
  try {
    const report = upgrade(root);
    const ours = JSON.parse(harnessFile(".harness/manifest.json"));
    const theirs = JSON.parse(readFileSync(manifestPath, "utf8"));
    assert.deepEqual(theirs.instance, ours.instance, "the instance list is still the framework's");
    assert.deepEqual(theirs.productRoots, ["app/", "web/", "tests/", "SECURITY.md"]);
    assert.deepEqual(report.keptInProductRoots, ["SECURITY.md"]);
    // A second upgrade finds it in productRoots already and moves nothing.
    assert.deepEqual(upgrade(root).keptInProductRoots, []);
    assert.deepEqual(JSON.parse(readFileSync(manifestPath, "utf8")).productRoots, ["app/", "web/", "tests/", "SECURITY.md"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  const cliRoot = adopter();
  const cliManifest = JSON.parse(readFileSync(path.join(cliRoot, ".harness/manifest.json"), "utf8"));
  cliManifest.instance = ["SECURITY.md"];
  writeFileSync(path.join(cliRoot, ".harness/manifest.json"), JSON.stringify(cliManifest));
  write(cliRoot, "SECURITY.md", "# Ours\n");
  try {
    let result = runUpgrade(cliRoot, "--dry-run");
    assert.match(result.output, /Would move to productRoots[^\n]*\n {4}SECURITY\.md/);
    result = runUpgrade(cliRoot);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /Moved to productRoots[^\n]*\n {4}SECURITY\.md/);
    assert.match(result.output, /manifest\.json classification \(tests\/ and the files listed below added to productRoots\)/);
  } finally {
    rmSync(cliRoot, { recursive: true, force: true });
  }
});

test("harness-upgrade --apply-scripts: adds the missing harness commands and make targets, keeps CRLF and backs both up (feat-074)", () => {
  const root = adopter();
  const pkg = `{\r\n  "name": "adopter",\r\n  "scripts": {\r\n    "lint": "node scripts/framework-check.mjs lint && eslint ."\r\n  }\r\n}\r\n`;
  const makefile = ".PHONY: lint\r\n\r\nlint:\r\n\t@npm run lint\r\n";
  write(root, "package.json", pkg);
  write(root, "Makefile", makefile);
  try {
    const scripts = missingHarnessScripts(root);
    const targets = missingMakeTargets(root);
    assert.ok(scripts.length > 0 && targets.length > 0, "the fixture lacks harness commands");

    let result = runUpgrade(root);
    assert.match(result.output, /add them to package\.json "scripts" \(or rerun with --apply-scripts to add them\)/);
    assert.match(result.output, /add them to your Makefile \(or rerun with --apply-scripts to add them\)/);
    assert.equal(readFileSync(path.join(root, "package.json"), "utf8"), pkg, "without the flag nothing is added");

    result = runUpgrade(root, "--dry-run", "--apply-scripts");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /Would add harness commands to package\.json:/);
    assert.match(result.output, /Would add make targets to your Makefile:/);
    assert.equal(readFileSync(path.join(root, "package.json"), "utf8"), pkg);
    assert.equal(readFileSync(path.join(root, "Makefile"), "utf8"), makefile);

    result = runUpgrade(root, "--apply-scripts");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /Added harness commands to package\.json:/);
    assert.match(result.output, /Added make targets to your Makefile:/);
    assert.doesNotMatch(result.output, /add them to package\.json|add them to your Makefile/, "nothing is left to paste");

    const after = readFileSync(path.join(root, "package.json"), "utf8");
    assert.doesNotMatch(after.replace(/\r\n/g, ""), /\n/, "package.json keeps CRLF");
    const added = JSON.parse(after).scripts;
    assert.equal(added.lint, "node scripts/framework-check.mjs lint && eslint .", "an existing script is never changed");
    for (const { name, command } of scripts) assert.equal(added[name], command, name);
    assert.deepEqual(Object.keys(added)[0], "lint", "new commands go after the adopter's own");

    const mk = readFileSync(path.join(root, "Makefile"), "utf8");
    assert.doesNotMatch(mk.replace(/\r\n/g, ""), /\n/, "the Makefile keeps CRLF");
    assert.ok(mk.startsWith(".PHONY: lint "), "the adopter's own lines stay first");
    const phony = mk.split("\r\n")[0].split(/\s+/);
    for (const { target, block } of targets) {
      assert.ok(phony.includes(target), `${target} is .PHONY`);
      assert.ok(mk.includes(block.replace(/\n/g, "\r\n")), `${target}'s block is appended`);
    }
    assert.match(mk, /\r\nlint:\r\n\t@npm run lint\r\n/, "an existing target is never changed");

    const backups = readdirSync(path.join(root, ".harness", "backups"));
    const files = path.join(root, ".harness", "backups", backups.at(-1), "files");
    assert.equal(gunzipSync(readFileSync(path.join(files, "package.json.gz"))).toString("utf8"), pkg);
    assert.equal(gunzipSync(readFileSync(path.join(files, "Makefile.gz"))).toString("utf8"), makefile);

    // Nothing is missing now: a second run adds nothing.
    assert.deepEqual(missingHarnessScripts(root), []);
    assert.deepEqual(missingMakeTargets(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("harness-upgrade: a package.json that would not round-trip is left alone and the commands are printed (feat-074)", () => {
  const root = adopter();
  const pkg = `{ "name": "adopter", "scripts": { "lint": "eslint ." } }\n`;
  write(root, "package.json", pkg);
  try {
    let result = runUpgrade(root);
    assert.match(result.output, /add them to package\.json "scripts":/);
    assert.doesNotMatch(result.output, /package\.json "scripts" \(or rerun with --apply-scripts/, "no hint the flag could not act on");
    result = runUpgrade(root, "--apply-scripts");
    assert.equal(result.exit, 0, result.output);
    assert.equal(readFileSync(path.join(root, "package.json"), "utf8"), pkg);
    assert.match(result.output, /not added: package\.json is formatted in a way the upgrade would change/);
    assert.match(result.output, /^ {4}"activate": "node scripts\/framework-check\.mjs activate",$/m);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("harness-upgrade --apply-scripts: creates a missing scripts object; a package.json with mixed line endings is left alone (feat-074)", () => {
  let root = adopter();
  write(root, "package.json", `{\n  "name": "adopter"\n}\n`);
  try {
    upgrade(root, { applyScripts: true });
    const scripts = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).scripts;
    assert.equal(scripts.activate, "node scripts/framework-check.mjs activate");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  root = adopter();
  const mixed = `{\r\n  "name": "adopter",\n  "scripts": {}\r\n}\n`;
  write(root, "package.json", mixed);
  try {
    const report = upgrade(root, { applyScripts: true });
    assert.equal(readFileSync(path.join(root, "package.json"), "utf8"), mixed);
    assert.equal(report.scriptsNotAdded, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("harness-upgrade --apply-scripts: a Makefile keeps its own bytes; continued .PHONY, multi-target rules and includes are respected (feat-074)", () => {
  let root = adopter();
  // A continued .PHONY, a multi-target rule, mixed line endings and trailing blank lines.
  const makefile = ".PHONY: lint \\\n\ttest\r\n\r\nlint test:\n\t@npm run $@\r\n\n\n";
  write(root, "Makefile", makefile);
  try {
    const targets = missingMakeTargets(root);
    assert.ok(!targets.some(({ target }) => target === "lint" || target === "test"), "lint and test are defined by the multi-target rule");
    upgrade(root, { applyScripts: true });
    const mk = readFileSync(path.join(root, "Makefile"), "utf8");
    const names = targets.map(({ target }) => target).join(" ");
    assert.ok(mk.startsWith(`.PHONY: lint \\\n\ttest ${names}\r\n\r\nlint test:\n\t@npm run $@\r\n\n\n`), JSON.stringify(mk.slice(0, 200)));
    assert.ok(mk.includes(`\n${targets[0].block}\n`), "new lines take the file's first line ending, LF here");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  root = adopter();
  const included = "include harness.mk\n\nlint:\n\t@npm run lint\n";
  write(root, "Makefile", included);
  try {
    const result = runUpgrade(root, "--apply-scripts");
    assert.equal(result.exit, 0, result.output);
    assert.equal(readFileSync(path.join(root, "Makefile"), "utf8"), included);
    assert.match(result.output, /New make targets — not added: your Makefile includes other files/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// feat-082: the marks that turn the generated block on reach a project's template, never its document.
test("harness-upgrade: refreshes the quality template and keeps the project's quality document byte for byte (feat-082)", () => {
  const root = adopter();
  const theirs = "# Quality\r\n\r\n| Module | Tests |\r\n|---|---|\r\n| app/ | B |\r\n\r\n- ours-1: rated by hand\r\n";
  write(root, "docs/quality-document.md", theirs);
  write(root, "templates/quality-document.md", "# Quality Document, as an older harness shipped it\n");
  try {
    upgrade(root);
    assert.match(readFileSync(path.join(root, "templates/quality-document.md"), "utf8"), /<!-- BEGIN GENERATED VERIFIED FEATURES -->/);
    assert.equal(readFileSync(path.join(root, "docs/quality-document.md"), "utf8"), theirs);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
