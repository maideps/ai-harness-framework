import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { cellEnv, normalizeFixtureScripts, spawnRunner } from "../../scripts/adoption-matrix.mjs";
import { adopt, HARNESS_ROOT, loadManifest } from "../../scripts/create-harness.mjs";
import { upgrade } from "../../scripts/harness-upgrade.mjs";
import { cleanup, commitAll, gitFeatureFixture, run, verifyReviewed, write } from "./framework-check-helpers.mjs";

test("adoption: graph PASS cannot replace product tests or a declared e2e (feat-079)", () => {
  const root = gitFeatureFixture([]);
  try {
    adopt(root, { skipExisting: true });
    normalizeFixtureScripts(root);
    const read = (file) => JSON.parse(readFileSync(path.join(root, file), "utf8"));
    const pkg = read("package.json");
    // Keep this regression focused on the real runtime and e2e commands.
    pkg.scripts.lint = "echo PASS: lint";
    pkg.scripts.build = "echo PASS: build";
    pkg.scripts["check-full"] = "npm run lint && npm run test && npm run build && npm run e2e";
    const save = () => write(root, "package.json", JSON.stringify(pkg));
    save();
    const add = (id, ...args) => {
      const result = run(root, "add-feature", [id, "Calculation", ...args]);
      assert.equal(result.exit, 0, result.output);
      return read("feature_list.json").features.at(-1);
    };
    const standard = add("feat-001");
    const cross = add("feat-002", "--layer", "Required e2e=npm run e2e");
    const sample = read("templates/feature-list.json").features[0];
    assert.deepEqual(standard.layers[1], sample.layers[1]);
    assert.equal(cross.layers.filter((layer) => layer.cmd.includes("npm run e2e")).length, 1);
    commitAll(root, "bootstrap");
    const start = run(root, "verify-chain", [], { CW_INIT_SH: "1" }, { unset: ["NODE_TEST_CONTEXT"] });
    assert.equal(start.exit, 0, start.output);
    assert.match(start.stdout, /\[SKIP\] Product tests.*package.json/);
    const unwired = run(root, "run-layer", ["test"]);
    assert.equal(unwired.exit, 0, unwired.output);
    assert.match(unwired.output, /PASS: Feature dependency graph and WIP/);
    assert.match(unwired.output, /\[SKIP\] Product tests/);
    assert.doesNotMatch(unwired.output, /\[PASS\] Layer 2/);
    const missing = verifyReviewed(root, ["feat-001"]);
    assert.equal(missing.exit, 1, missing.output);
    assert.match(missing.output, /Product tests.*package.json/);
    pkg.scripts.test += " && node --test calculation.test.cjs";
    save();
    write(root, "calculation.test.cjs", "require('node:test')('calculation', () => require('node:assert/strict').equal(require('./total.cjs')(5, 2), 10));\n");
    write(root, "total.cjs", "module.exports = (price, quantity) => price + quantity;\n");
    commitAll(root, "connect the product test");
    const red = verifyReviewed(root, ["feat-001"]);
    assert.equal(red.exit, 1, red.output);
    assert.match(red.output, /7 !== 10/);
    write(root, "total.cjs", "module.exports = (price, quantity) => price * quantity;\n");
    const commit = commitAll(root, "correct the calculation");
    const green = verifyReviewed(root, ["feat-001"]);
    assert.equal(green.exit, 0, green.output);
    assert.match(green.output, /node --test calculation.test.cjs/);
    assert.match(green.output, /\[SKIP\].*e2e|\[SKIP\].*Adoption matrix/);
    const history = read(".harness/state/feat-001.json");
    const evidence = JSON.parse(history.evidence);
    assert.equal(evidence.commit, commit);
    assert.equal(evidence.bound, true);
    assert.equal(evidence.layers[1].productCommand, "node --test calculation.test.cjs");
    assert.equal(evidence.layers[1].result, "PASS");
    pkg.scripts.e2e = "echo PASS: setup && node scripts/framework-check.mjs e2e";
    save();
    commitAll(root, "green setup cannot stand in for e2e");
    const noE2e = verifyReviewed(root, ["feat-002"]);
    assert.equal(noE2e.exit, 1, noE2e.output);
    assert.match(noE2e.output, /\[FAIL\] Required e2e/);
    pkg.scripts.e2e = "node --test calculation.test.cjs";
    save();
    commitAll(root, "wire e2e");
    const verified = verifyReviewed(root, ["feat-002"]);
    assert.equal(verified.exit, 0, verified.output);
    pkg.scripts.e2e = "node scripts/framework-check.mjs e2e && node --test calculation.test.cjs";
    save();
    commitAll(root, "chain the e2e tool after the harness");
    const chained = verifyReviewed(root, ["feat-002"]);
    assert.equal(chained.exit, 0, chained.output);
    const e2e = JSON.parse(read(".harness/state/feat-002.json").evidence).layers.at(-1);
    assert.equal(e2e.productCommand, "node --test calculation.test.cjs");
    assert.equal(e2e.skipReported, false);
    assert.deepEqual(read(".harness/state/feat-001.json"), history);
  } finally {
    cleanup(root);
  }
});

test("adopter scaffold has project CI and an editable Node version", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "cw-adopter-test-"));
  try {
    adopt(root);
    const manifest = loadManifest();
    const workflow = readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8");
    assert.ok(!manifest.core.includes(".nvmrc"));
    assert.ok(manifest.instance.includes(".nvmrc"));
    assert.doesNotMatch(
      readFileSync(path.join(root, "docs/PRODUCT.md"), "utf8"),
      /\[Describe what this system does|\[Primary user flow/,
    );
    assert.equal(readFileSync(path.join(HARNESS_ROOT, "templates/nvmrc"), "utf8"), "24\n");
    assert.equal(
      readFileSync(path.join(root, ".nvmrc"), "utf8"),
      readFileSync(path.join(HARNESS_ROOT, "templates/nvmrc"), "utf8"),
    );
    assert.match(workflow, /node-version-file: \.nvmrc/);
    assert.match(workflow, /CW_SKIP_ADOPTION_MATRIX: "1"/);
    assert.match(workflow, /npm run setup --if-present/);
    assert.match(workflow, /run: npm run check\b/);
    assert.match(workflow, /run: npm run check-arch\b/);
    assert.doesNotMatch(workflow, /matrix:|setup-python|setup-go|rust-toolchain|make check|branches: \[master\]/);

    writeFileSync(path.join(root, ".nvmrc"), "22.14.0\n", "utf8");
    adopt(root, { skipExisting: true });
    assert.equal(readFileSync(path.join(root, ".nvmrc"), "utf8"), "22.14.0\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function fixtureWith(scripts) {
  const root = mkdtempSync(path.join(os.tmpdir(), "cw-matrix-test-"));
  writeFileSync(path.join(root, "package.json"), `${JSON.stringify({ name: "x", scripts }, null, 2)}\n`, "utf8");
  return root;
}

function scriptsOf(root) {
  return JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).scripts;
}

test("normalizeFixtureScripts: resets customised layer scripts to the canonical harness values", () => {
  const root = fixtureWith({
    lint: "node scripts/framework-check.mjs lint && node tools/py.mjs -m ruff check .",
    test: "pytest",
    e2e: "node tools/skip.mjs no e2e yet",
    check: "node tools/everything.mjs",
  });
  try {
    normalizeFixtureScripts(root);
    const scripts = scriptsOf(root);
    for (const layer of ["lint", "typecheck", "test", "build", "e2e", "dev"]) {
      assert.equal(scripts[layer], `node scripts/framework-check.mjs ${layer}`, `${layer} is canonical`);
    }
    assert.equal(scripts.check, "node scripts/framework-check.mjs check");
    assert.equal(
      scripts["check-full"],
      "npm run lint && npm run check-arch && npm run typecheck && npm run test && npm run build && npm run e2e && npm run verify-all && npm run quality",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("normalizeFixtureScripts: leaves unrelated adopter scripts alone", () => {
  const root = fixtureWith({ "setup:backend": "node tools/py.mjs setup", custom: "echo custom" });
  try {
    normalizeFixtureScripts(root);
    const scripts = scriptsOf(root);
    assert.equal(scripts["setup:backend"], "node tools/py.mjs setup");
    assert.equal(scripts.custom, "echo custom");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("normalizeFixtureScripts: tolerates a package.json with no scripts block", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "cw-matrix-test-"));
  writeFileSync(path.join(root, "package.json"), '{ "name": "x" }\n', "utf8");
  try {
    normalizeFixtureScripts(root);
    assert.equal(scriptsOf(root).lint, "node scripts/framework-check.mjs lint");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("cellEnv: drops an inherited CW_INIT_SH and marks the cell, keeping the rest", () => {
  const env = cellEnv({ CW_INIT_SH: "1", CW_SKIP_ADOPTION_MATRIX: "1", PATH: "/bin" });
  assert.equal(env.CW_INIT_SH, undefined);
  assert.equal(env.CW_ADOPTION_CELL, "1");
  assert.equal(env.CW_SKIP_ADOPTION_MATRIX, "1");
  assert.equal(env.PATH, "/bin");
});

test("spawnRunner: a timed-out cell reports a failure with the spawn error, instead of throwing", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "cw-matrix-test-"));
  try {
    const result = spawnRunner(root, ["lint"], 1);
    assert.equal(result.exit, 1);
    assert.match(result.output, /ETIMEDOUT/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("adopt: installs default line-ending rules and upgrades preserve adopter rules", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "cw-gitattributes-test-"));
  try {
    adopt(root, { skipExisting: true });
    const attributesPath = path.join(root, ".gitattributes");
    assert.equal(
      readFileSync(attributesPath, "utf8"),
      "* text=auto eol=lf\n*.cmd text eol=crlf\n*.bat text eol=crlf\n",
    );

    const customRules = "*.ps1 text eol=crlf\n";
    writeFileSync(attributesPath, customRules, "utf8");
    upgrade(root);
    assert.equal(readFileSync(attributesPath, "utf8"), customRules);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
