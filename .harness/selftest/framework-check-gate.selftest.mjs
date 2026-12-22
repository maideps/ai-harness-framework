import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fixture, write, run, cleanup, splitFeatureFixture, NODE, gitFeatureFixture, verifyReviewed, evidenceFeature, writeDeclarations, git, commitAll, markPassing, SCOPE_STEPS, scopeFixture, ran, SETTLED_REVIEW } from "./framework-check-helpers.mjs";

test("verify-feature: records passing evidence in the shard, never rewrites feature_list.json", () => {
  const root = fixture();
  write(root, "feature_list.json", `${JSON.stringify(
    {
      features: [
        {
          id: "feat-001",
          name: "One",
          behavior: "b",
          verification: "v",
          dependencies: [],
          layers: [
            { label: "L", cmd: `${NODE} -e "process.exit(0)"`, repair: "r" },
            { label: "Optional", cmd: `${NODE} -e "console.log('[SKIP] optional')"`, repair: "r", required: false },
          ],
        },
      ],
    },
    null,
    2,
  )}\n`);
  spawnSync("git", ["init", "-q"], { cwd: root });
  spawnSync("git", ["config", "user.name", "Test"], { cwd: root });
  spawnSync("git", ["config", "user.email", "test@example.com"], { cwd: root });
  spawnSync("git", ["add", "feature_list.json"], { cwd: root });
  spawnSync("git", ["commit", "-qm", "fixture"], { cwd: root });
  const declarationsBefore = readFileSync(path.join(root, "feature_list.json"), "utf8");
  try {
    const result = verifyReviewed(root, ["feat-001"]);
    assert.equal(result.exit, 0, result.output);
    assert.equal(readFileSync(path.join(root, "feature_list.json"), "utf8"), declarationsBefore, "feature_list.json must be byte-identical after verify-feature");
    const shard = JSON.parse(readFileSync(path.join(root, ".harness/state/feat-001.json"), "utf8"));
    assert.equal(shard.state, "passing");
    const cleanEvidence = JSON.parse(shard.evidence);
    assert.match(cleanEvidence.summary, /All required verification layers passed/);
    assert.equal(cleanEvidence.commit, spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).stdout.trim());
    assert.equal(cleanEvidence.dirty, false);
    assert.deepEqual(
      cleanEvidence.layers.map(({ label, result, skipReported }) => ({ label, result, skipReported })),
      [
        { label: "L", result: "PASS", skipReported: false },
        { label: "Optional", result: "SKIP", skipReported: true },
      ],
    );
    for (const [index, layer] of cleanEvidence.layers.entries()) {
      assert.equal(layer.cmd, index === 0 ? `${NODE} -e "process.exit(0)"` : `${NODE} -e "console.log('[SKIP] optional')"`);
      assert.equal(typeof layer.durationMs, "number");
      assert.ok(layer.durationMs >= 0);
      assert.ok(existsSync(path.join(root, layer.log)), `missing log ${layer.log}`);
    }
    assert.equal(cleanEvidence.layers[1].log, ".harness/logs/feat-001/02-optional.log");
    assert.match(readFileSync(path.join(root, cleanEvidence.layers[1].log), "utf8"), /\[SKIP\] optional/);

    assert.equal(cleanEvidence.bound, true);
    assert.match(cleanEvidence.checksHash, /^[0-9a-f]{16}$/);

    write(root, "dirty-marker.txt", "dirty\n");
    const dirtyResult = verifyReviewed(root, ["feat-001", "--allow-dirty"]);
    assert.equal(dirtyResult.exit, 0, dirtyResult.output);
    const dirtyShard = JSON.parse(readFileSync(path.join(root, ".harness/state/feat-001.json"), "utf8"));
    const dirtyEvidence = JSON.parse(dirtyShard.evidence);
    assert.equal(dirtyEvidence.dirty, true);
    assert.equal(dirtyEvidence.bound, false);
    assert.match(dirtyEvidence.summary, /unbound: verified with uncommitted changes/);
  } finally {
    cleanup(root);
  }
});

function readEvidence(root, featureId = "feat-001") {
  const shard = JSON.parse(readFileSync(path.join(root, `.harness/state/${featureId}.json`), "utf8"));
  return { state: shard.state, evidence: shard.evidence ? JSON.parse(shard.evidence) : null };
}

test("verify-feature: uncommitted code refuses before any layer runs (feat-030)", () => {
  const root = gitFeatureFixture([
    evidenceFeature({ state: "active", layers: [{ label: "L", cmd: `${NODE} -e "require('fs').writeFileSync('layer-ran.txt','x')"`, repair: "r" }] }),
  ]);
  try {
    write(root, "src/app.js", "console.log('uncommitted');\n");
    const result = verifyReviewed(root, ["feat-001"]);
    assert.equal(result.exit, 1, result.output);
    assert.match(result.output, /1 uncommitted change\(s\) outside harness bookkeeping/);
    assert.match(result.output, /src\/app\.js/);
    assert.match(result.output, /--allow-dirty/);
    assert.equal(existsSync(path.join(root, "layer-ran.txt")), false, "no layer may run on a refused tree");
    assert.equal(readEvidence(root).state, "active");
  } finally {
    cleanup(root);
  }
});

test("verify-feature: a modified tracked file refuses too, not only untracked ones (feat-030)", () => {
  const root = gitFeatureFixture([evidenceFeature({ state: "active" })]);
  try {
    write(root, "feature_list.json", `${readFileSync(path.join(root, "feature_list.json"), "utf8")}\n`);
    const result = verifyReviewed(root, ["feat-001"]);
    assert.equal(result.exit, 1, result.output);
    assert.match(result.output, /feature_list\.json/);
  } finally {
    cleanup(root);
  }
});

test("verify-feature: uncommitted harness bookkeeping does not block, and the evidence is bound (feat-030)", () => {
  const root = gitFeatureFixture([evidenceFeature({ state: "active" })]);
  try {
    // activate rewrote the shard; a session note and dashboard are in progress
    write(root, ".harness/state/feat-001.json", `${JSON.stringify({ state: "active", evidence: "" }, null, 2)}\n`);
    write(root, "progress/001-2026-11-05.md", "### Session 001\n");
    write(root, "PROGRESS.md", "# Progress\n");
    write(root, "session-handoff.md", "notes\n");
    write(root, ".harness/traces/session-start-1.json", "{}\n");
    const result = verifyReviewed(root, ["feat-001"]);
    assert.equal(result.exit, 0, result.output);
    const { state, evidence } = readEvidence(root);
    assert.equal(state, "passing");
    assert.equal(evidence.bound, true);
    assert.equal(evidence.dirty, false);
    assert.doesNotMatch(evidence.summary, /unbound/);
  } finally {
    cleanup(root);
  }
});

test("verify-feature: a layer that leaves a new file behind fails instead of recording evidence (feat-030)", () => {
  const root = gitFeatureFixture([
    evidenceFeature({ state: "active", layers: [{ label: "Writes", cmd: `${NODE} -e "require('fs').writeFileSync('coverage.out','x')"`, repair: "r" }] }),
  ]);
  try {
    const result = verifyReviewed(root, ["feat-001"]);
    assert.equal(result.exit, 1, result.output);
    assert.match(result.output, /verification layers left 1 uncommitted change/);
    assert.match(result.output, /coverage\.out/);
    assert.equal(readEvidence(root).state, "active");
  } finally {
    cleanup(root);
  }
});

test("verify-feature: outside a git repository the evidence is recorded unbound with a NOTE (feat-030)", () => {
  const root = fixture();
  writeDeclarations(root, [evidenceFeature()]);
  try {
    const result = verifyReviewed(root, ["feat-001"]);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /NOTE: not a git repository/);
    const { evidence } = readEvidence(root);
    assert.equal(evidence.bound, false);
    assert.match(evidence.summary, /unbound: not a git repository/);
  } finally {
    cleanup(root);
  }
});

test("verify-feature: an unknown option fails instead of being taken as the feature id (feat-030)", () => {
  const root = fixture();
  writeDeclarations(root, [evidenceFeature()]);
  try {
    const result = verifyReviewed(root, ["feat-001", "--alow-dirty"]);
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /unknown verify-feature option --alow-dirty/);
  } finally {
    cleanup(root);
  }
});

// ---- feat-034 (D-045): the end-of-session steps agents skipped ------------

test("verify-feature: a bound pass records a verify-feature trail; an unbound pass does not (feat-034)", () => {
  const root = gitFeatureFixture([evidenceFeature({ state: "active" })]);
  const unbound = fixture();
  writeDeclarations(unbound, [evidenceFeature()]);
  try {
    assert.equal(verifyReviewed(root, ["feat-001"]).exit, 0);
    const trails = readdirSync(path.join(root, ".harness", "trails")).filter((name) => /-verify-feature-feat-001\.json$/.test(name));
    assert.equal(trails.length, 1, "one trail named after the feature");
    const trail = JSON.parse(readFileSync(path.join(root, ".harness", "trails", trails[0]), "utf8"));
    const { evidence } = readEvidence(root);
    assert.equal(trail.kind, "verify-feature");
    assert.equal(trail.feature, "feat-001");
    assert.equal(trail.commit, evidence.commit);
    assert.equal(trail.checksHash, evidence.checksHash);

    assert.equal(verifyReviewed(unbound, ["feat-001"]).exit, 0);
    assert.equal(existsSync(path.join(unbound, ".harness", "trails")), false, "no trail for evidence that names no commit");
  } finally {
    cleanup(root);
    cleanup(unbound);
  }
});

// ---- feat-044 (D-057): captures collected by verify-feature ----------------

// A committed git fixture whose layer runs shoot.mjs, which writes the named files under
// shots/; shots/old.png is left over from an earlier run (an hour old). `ignore` decides whether
// shots/ is gitignored, as the docs require.
function captureFixture({ writes = ["shots/a.png", "shots/sub/b.png"], captures = ["shots/**/*.png"], ignore = true } = {}) {
  const root = gitFeatureFixture([
    evidenceFeature({ state: "active", layers: [{ label: "E2E shots", cmd: `${NODE} shoot.mjs`, repair: "r", captures }] }),
  ]);
  write(root, "shoot.mjs", `import { mkdirSync, writeFileSync } from "node:fs";\nimport path from "node:path";\nfor (const file of ${JSON.stringify(writes)}) { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, "png:" + file); }\nconsole.log("[PASS] shots taken");\n`);
  if (ignore) write(root, ".gitignore", "shots/\n");
  spawnSync("git", ["add", "-A"], { cwd: root });
  spawnSync("git", ["commit", "-q", "-m", "shoot"], { cwd: root });
  write(root, "shots/old.png", "png:old");
  const hourAgo = new Date(Date.now() - 3600 * 1000);
  utimesSync(path.join(root, "shots/old.png"), hourAgo, hourAgo);
  return root;
}

test("verify-feature: collects the captures a layer wrote this run, copies and hashes them, ignores leftovers (feat-044)", () => {
  const root = captureFixture();
  try {
    const result = verifyReviewed(root, ["feat-001"]);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /Captures \(2\) — open each one and compare it to the feature's declared behavior/);
    const { state, evidence } = readEvidence(root);
    assert.equal(state, "passing");
    const captures = evidence.layers[0].captures;
    assert.deepEqual(captures.map((capture) => capture.path), [
      ".harness/logs/feat-001/captures/01-e2e-shots/shots/a.png",
      ".harness/logs/feat-001/captures/01-e2e-shots/shots/sub/b.png",
    ]);
    for (const capture of captures) {
      const bytes = readFileSync(path.join(root, capture.path));
      assert.equal(capture.bytes, bytes.length);
      assert.equal(capture.sha256, createHash("sha256").update(bytes).digest("hex"));
    }
    assert.doesNotMatch(result.stdout, /old\.png/, "a file from an earlier run is not evidence");
  } finally {
    cleanup(root);
  }
});

test("verify-feature: a layer that declares captures but writes none fails (feat-044)", () => {
  const root = captureFixture({ writes: [] });
  try {
    const result = verifyReviewed(root, ["feat-001"]);
    assert.equal(result.exit, 1, result.output);
    assert.match(result.stdout, /declares captures \(shots\/\*\*\/\*\.png\) but this run wrote none/);
    assert.notEqual(readEvidence(root).state, "passing");
  } finally {
    cleanup(root);
  }
});

test("verify-feature: captures in a folder git tracks fail with the folder to ignore, before or after the layers (feat-044)", () => {
  const root = captureFixture({ ignore: false });
  try {
    const leftover = verifyReviewed(root, ["feat-001"]);
    assert.equal(leftover.exit, 1, leftover.output);
    assert.match(leftover.stdout, /uncommitted change\(s\) outside harness bookkeeping[\s\S]*Declared captures are among them: add shots\/ to \.gitignore/);
    rmSync(path.join(root, "shots"), { recursive: true, force: true });
    const fresh = verifyReviewed(root, ["feat-001"]);
    assert.equal(fresh.exit, 1, fresh.output);
    assert.match(fresh.stdout, /The verification layers left[\s\S]*Declared captures are among them: add shots\/ to \.gitignore/);
  } finally {
    cleanup(root);
  }
});

test("verify-feature: a dependency whose layers changed after it passed blocks its dependents (feat-030)", () => {
  const root = fixture();
  const dependency = evidenceFeature();
  const dependent = evidenceFeature({ id: "feat-002", name: "Two", dependencies: ["feat-001"] });
  writeDeclarations(root, [dependency, dependent]);
  try {
    assert.equal(verifyReviewed(root, ["feat-001"]).exit, 0);
    writeDeclarations(root, [evidenceFeature({ layers: [{ ...dependency.layers[0], cmd: `${NODE} -e "process.exit(0) // v2"` }] }), dependent]);
    const blocked = verifyReviewed(root, ["feat-002"]);
    assert.equal(blocked.exit, 1, blocked.output);
    assert.match(blocked.output, /depends on features whose verification layers changed after they passed: feat-001/);

    assert.equal(verifyReviewed(root, ["feat-001"]).exit, 0, "re-verifying the dependency refreshes its evidence");
    const unblocked = verifyReviewed(root, ["feat-002"]);
    assert.equal(unblocked.exit, 0, unblocked.output);
  } finally {
    cleanup(root);
  }
});

// ---- H01: a required layer that only reports SKIP must not pass -----------
// (2026-09-08 external review of a downstream adopter: a feature went
// "passing" while its required layer printed only [SKIP] and did nothing.)

test("verify-feature: npm aliases and Node flags cannot hide zero passes (feat-079 review)", () => {
  for (const [cmd, scripts] of [
    ["npm test", { test: "npm run test:unit", "test:unit": "node --test" }],
    ["npm run test", { test: "node --enable-source-maps --test" }],
    ["npm run e2e", { e2e: "npm run browser", browser: "node --test" }],
    ["npm run test", { test: 'node -e "console.log(\'1 skipped in 0.01s\')"' }],
  ]) {
    const root = splitFeatureFixture([evidenceFeature({ layers: [{ label: "Required", cmd, repair: "Connect tests." }] })]);
    try {
      write(root, "package.json", JSON.stringify({ scripts }));
      const result = verifyReviewed(root, ["feat-001"]);
      assert.equal(result.exit, 1, result.output);
      assert.match(result.output, /No product test passed/);
      assert.equal(existsSync(path.join(root, ".harness/state/feat-001.json")), false);
    } finally {
      cleanup(root);
    }
  }
});

test("verify-feature: npm test needs a real product test even with exit zero (feat-079)", () => {
  const root = splitFeatureFixture([evidenceFeature({ layers: [{ label: "Product", cmd: "npm test", repair: "Connect tests." }] })]);
  try {
    write(root, "package.json", JSON.stringify({ scripts: { test: "node --test" } }));
    for (const content of ["", "require('node:test').skip('pending', () => {});"]) {
      if (content) write(root, "product.test.cjs", content);
      const result = verifyReviewed(root, ["feat-001"]);
      assert.equal(result.exit, 1, result.output);
      assert.match(result.output, /No product test passed/);
      assert.equal(existsSync(path.join(root, ".harness/state/feat-001.json")), false);
    }
    write(root, "product.test.cjs", "require('node:test')('working', () => require('node:assert/strict').equal(5 * 2, 10));");
    const result = verifyReviewed(root, ["feat-001"]);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /PASS: Feature dependency graph and WIP/);
    assert.match(result.output, /Product command: node --test/);
  } finally {
    cleanup(root);
  }
});

test("verify-feature: a required layer that only reports SKIP fails, not passes", () => {
  const root = fixture();
  write(root, "feature_list.json", `${JSON.stringify(
    {
      features: [
        {
          id: "feat-001",
          name: "One",
          behavior: "b",
          verification: "v",
          dependencies: [],
          layers: [
            { label: "Vacuous", cmd: `${NODE} -e "console.log('[SKIP] nothing was configured')"`, repair: "r" },
          ],
        },
      ],
    },
    null,
    2,
  )}\n`);
  try {
    const result = verifyReviewed(root, ["feat-001"]);
    assert.equal(result.exit, 1, result.output);
    assert.match(result.output, /\[FAIL\] Vacuous .* required layer reported only SKIP, nothing was verified/);
    assert.match(result.output, /set "required": false on it in feature_list\.json/);
    assert.equal(existsSync(path.join(root, ".harness/state/feat-001.json")), false);
  } finally {
    cleanup(root);
  }
});

test("verify-feature: an optional SKIP allows closure but never earns PASS evidence", () => {
  const root = fixture();
  write(root, "feature_list.json", `${JSON.stringify(
    {
      features: [
        {
          id: "feat-001",
          name: "One",
          behavior: "b",
          verification: "v",
          dependencies: [],
          layers: [
            {
              label: "Vacuous but optional",
              cmd: `${NODE} -e "console.log('[SKIP] optional toolchain not installed')"`,
              repair: "r",
              required: false,
            },
          ],
        },
      ],
    },
    null,
    2,
  )}\n`);
  try {
    const result = verifyReviewed(root, ["feat-001"]);
    assert.equal(result.exit, 0, result.output);
    const shard = JSON.parse(readFileSync(path.join(root, ".harness/state/feat-001.json"), "utf8"));
    assert.equal(shard.state, "passing");
    assert.match(result.stdout, /\[SKIP\] Vacuous but optional/);
    assert.equal(JSON.parse(shard.evidence).layers[0].result, "SKIP");
  } finally {
    cleanup(root);
  }
});

test("verify-feature: a SKIP alongside a real PASS in the same layer is informational, not a failure", () => {
  const root = fixture();
  write(root, "feature_list.json", `${JSON.stringify(
    {
      features: [
        {
          id: "feat-001",
          name: "One",
          behavior: "b",
          verification: "v",
          dependencies: [],
          layers: [
            {
              label: "Mixed",
              cmd: `${NODE} -e "console.log('[PASS] core check'); console.log('[SKIP] optional toolchain cell')"`,
              repair: "r",
            },
          ],
        },
      ],
    },
    null,
    2,
  )}\n`);
  try {
    const result = verifyReviewed(root, ["feat-001"]);
    assert.equal(result.exit, 0, result.output);
    const shard = JSON.parse(readFileSync(path.join(root, ".harness/state/feat-001.json"), "utf8"));
    assert.equal(shard.state, "passing");
    assert.match(JSON.parse(shard.evidence).summary, /SKIP reported in: Mixed/);
  } finally {
    cleanup(root);
  }
});

test("verify-feature: a layer whose own pass evidence uses \"PASS:\" (not \"[PASS]\") alongside a nested [SKIP] is not vacuous", () => {
  // framework-check.mjs's own pass()/fail() helpers print "PASS: <message>"
  // (no brackets) — a layer like "npm run check" that only emits that
  // colon-style convention at its own level, while nested output elsewhere
  // contains bracket-style [SKIP] lines, must not be misread as vacuous.
  const root = fixture();
  write(root, "feature_list.json", `${JSON.stringify(
    {
      features: [
        {
          id: "feat-001",
          name: "One",
          behavior: "b",
          verification: "v",
          dependencies: [],
          layers: [
            {
              label: "Colon style",
              cmd: `${NODE} -e "console.log('PASS: core command result'); console.log('[SKIP] nested optional toolchain')"`,
              repair: "r",
            },
          ],
        },
      ],
    },
    null,
    2,
  )}\n`);
  try {
    const result = verifyReviewed(root, ["feat-001"]);
    assert.equal(result.exit, 0, result.output);
    const shard = JSON.parse(readFileSync(path.join(root, ".harness/state/feat-001.json"), "utf8"));
    assert.equal(shard.state, "passing");
  } finally {
    cleanup(root);
  }
});

test("verify-feature: a failing layer shows its last output lines and names its log", () => {
  const root = fixture();
  write(root, "feature_list.json", `${JSON.stringify(
    {
      features: [
        {
          id: "feat-001",
          name: "One",
          behavior: "b",
          verification: "v",
          dependencies: [],
          layers: [
            {
              label: "Unit tests",
              cmd: `${NODE} -e "console.log('step one ran'); console.error('broke on step two'); process.exit(3)"`,
              repair: "r",
            },
          ],
        },
      ],
    },
    null,
    2,
  )}\n`);
  try {
    const result = verifyReviewed(root, ["feat-001"]);
    assert.equal(result.exit, 1, result.output);
    assert.match(result.output, /Last lines of output:/);
    assert.match(result.output, /step one ran/);
    assert.match(result.output, /broke on step two/);
    assert.match(result.output, /\[FAIL\] Unit tests \(\d+(\.\d)? m?s\) — full output: \.harness\/logs\/feat-001\/01-unit-tests\.log/);
    const log = readFileSync(path.join(root, ".harness/logs/feat-001/01-unit-tests.log"), "utf8");
    assert.match(log, /step one ran/);
    assert.match(log, /--- stderr ---[\s\S]*broke on step two/);
    // Logs are local diagnostics: the folder ignores itself.
    assert.equal(readFileSync(path.join(root, ".harness/logs/.gitignore"), "utf8"), "*\n");
    // A failed run records nothing.
    assert.equal(existsSync(path.join(root, ".harness/state/feat-001.json")), false);
  } finally {
    cleanup(root);
  }
});

// master holds feat-001 planned; branch work adds its code, and the returned commit is the
// one the evidence will name.
function evidenceFixture() {
  const root = splitFeatureFixture([{ id: "feat-001", name: "One", dependencies: [], state: "planned" }]);
  git(root, "init", "-q", "-b", "master");
  git(root, "config", "user.email", "test@example.com");
  git(root, "config", "user.name", "Test");
  commitAll(root, "base");
  git(root, "checkout", "-q", "-b", "work");
  write(root, "src/app.js", "export const x = 1;\n");
  return { root, evidenceCommit: commitAll(root, "feat-001 code") };
}

test("evidence-check: passes when only bookkeeping changed after the evidence commit (feat-055)", () => {
  const { root, evidenceCommit } = evidenceFixture();
  try {
    markPassing(root, "feat-001", evidenceCommit);
    write(root, "progress/001-2026-01-01.md", "# Session 001\n");
    write(root, "README.md", "# App\n");
    commitAll(root, "record evidence, session note, README");
    const result = run(root, "evidence-check");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /Base: master/);
    assert.match(result.output, /Evidence matches the merged code for feat-001/);
  } finally {
    cleanup(root);
  }
});

test("evidence-check: a code edit committed after the evidence commit fails, naming the feature and the file (feat-055)", () => {
  const { root, evidenceCommit } = evidenceFixture();
  try {
    markPassing(root, "feat-001", evidenceCommit);
    commitAll(root, "record evidence");
    write(root, "src/app.js", "export const x = 2;\n");
    commitAll(root, "late edit");
    const result = run(root, "evidence-check");
    assert.equal(result.exit, 1, result.output);
    assert.match(result.output, new RegExp(`feat-001: changed after its evidence commit ${evidenceCommit}`));
    assert.match(result.output, /src\/app\.js/);
    assert.match(result.output, /npm run verify-feature -- feat-001/);
  } finally {
    cleanup(root);
  }
});

test("evidence-check: an evidence commit that is not an ancestor of HEAD, or unbound evidence, fails (feat-055)", () => {
  const { root } = evidenceFixture();
  try {
    git(root, "checkout", "-q", "-b", "elsewhere", "master");
    write(root, "src/other.js", "1\n");
    const foreign = commitAll(root, "unrelated");
    git(root, "checkout", "-q", "work");
    markPassing(root, "feat-001", foreign);
    commitAll(root, "record foreign evidence");
    let result = run(root, "evidence-check");
    assert.equal(result.exit, 1, result.output);
    assert.match(result.output, new RegExp(`evidence commit ${foreign} is not an ancestor of HEAD`));

    markPassing(root, "feat-001", git(root, "rev-parse", "--short", "HEAD"), { bound: false });
    commitAll(root, "record unbound evidence");
    result = run(root, "evidence-check");
    assert.equal(result.exit, 1, result.output);
    assert.match(result.output, /feat-001: its evidence is not bound to a commit/);
  } finally {
    cleanup(root);
  }
});

test("evidence-check: a branch with no newly passing feature passes; base commits merged in are not counted (feat-055)", () => {
  const { root, evidenceCommit } = evidenceFixture();
  try {
    let result = run(root, "evidence-check");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /No feature became passing on this branch/);

    markPassing(root, "feat-001", evidenceCommit);
    commitAll(root, "record evidence");
    git(root, "checkout", "-q", "master");
    write(root, "src/master-only.js", "1\n");
    commitAll(root, "work landed on master meanwhile");
    git(root, "checkout", "-q", "work");
    git(root, "merge", "-q", "--no-edit", "master");
    result = run(root, "evidence-check");
    assert.equal(result.exit, 0, result.output);
    assert.doesNotMatch(result.output, /master-only/);
  } finally {
    cleanup(root);
  }
});

test("evidence-check: --base selects the base; an unknown base or none found fails clearly (feat-055)", () => {
  const { root, evidenceCommit } = evidenceFixture();
  try {
    markPassing(root, "feat-001", evidenceCommit);
    commitAll(root, "record evidence");
    git(root, "branch", "release");
    write(root, "src/app.js", "export const x = 3;\n");
    commitAll(root, "edit after release was cut");
    // Against release, feat-001 was already passing there: nothing new to check.
    let result = run(root, "evidence-check", ["--base", "release"]);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /Base: release/);
    assert.match(result.output, /No feature became passing/);
    // Against master (the default), the late edit is caught.
    assert.equal(run(root, "evidence-check").exit, 1);

    result = run(root, "evidence-check", ["--base", "no-such-ref"]);
    assert.equal(result.exit, 1);
    assert.match(result.output, /base no-such-ref is not a commit/);
    git(root, "branch", "-m", "master", "trunk");
    result = run(root, "evidence-check");
    assert.equal(result.exit, 1);
    assert.match(result.output, /cannot find the base branch.*pass --base <ref>/);
  } finally {
    cleanup(root);
  }
});

test("verify-feature: an exported CW_INIT_SH does not reach the layers, which would skip what a session start skips (feat-076)", () => {
  const root = scopeFixture();
  try {
    const declarations = JSON.parse(readFileSync(path.join(root, "feature_list.json"), "utf8"));
    declarations.features[0].layers = [{ label: "Layer 1: Env", cmd: "node env.js" }];
    write(root, "env.js", "console.log('[PASS] init=' + process.env.CW_INIT_SH);\n");
    write(root, "feature_list.json", `${JSON.stringify(declarations, null, 2)}\n`);
    commitAll(root, "print the variable");
    write(root, ".harness/reviews/feat-001.md", "Reviewer: subagent\n\n## Findings\n\nnone\n");
    const result = run(root, "verify-feature", ["feat-001"], { CW_INIT_SH: "1" });
    assert.equal(result.exit, 0, result.output);
    const logDir = path.join(root, ".harness", "logs", "feat-001");
    const log = readdirSync(logDir).map((file) => readFileSync(path.join(logDir, file), "utf8")).join("\n");
    assert.match(log, /init=undefined/);
  } finally {
    cleanup(root);
  }
});

test("verify-feature: a Layer 3 of npm run check runs every step even on a docs-only change (feat-056)", () => {
  const root = scopeFixture();
  try {
    write(root, "README.md", "# X\n\nMore.\n");
    commitAll(root, "docs only");
    const result = verifyReviewed(root, ["feat-001"]);
    assert.equal(result.exit, 0, result.output);
    const logDir = path.join(root, ".harness", "logs", "feat-001");
    const log = readdirSync(logDir).map((file) => readFileSync(path.join(logDir, file), "utf8")).join("\n");
    assert.deepEqual(ran(log), SCOPE_STEPS);
    assert.match(log, /full \(HARNESS_CHECK_FULL=gate\)/);
  } finally {
    cleanup(root);
  }
});

// master holds feat-001 active with one clarification; branch `work` adds its committed code.
function reviewFixture() {
  const clarifications = [{ question: "What does x hold?", answer: "The number 1.", source: "human" }];
  const root = splitFeatureFixture([evidenceFeature({ name: "Holds x", behavior: "x is exported and holds 1.", verification: "A test reads x.", state: "active", clarifications })]);
  git(root, "init", "-q", "-b", "master");
  git(root, "config", "user.email", "test@example.com");
  git(root, "config", "user.name", "Test");
  commitAll(root, "base");
  git(root, "checkout", "-q", "-b", "work");
  write(root, "src/app.js", "export const x = 1;\n");
  return { root, codeCommit: commitAll(root, "feat-001 code") };
}

test("review: prints the declaration, clarifications, checklist and diff, and names the review file (feat-066)", () => {
  const { root } = reviewFixture();
  try {
    let result = run(root, "review", ["feat-001"]);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /=== Review brief: feat-001 — Holds x \(active\) ===/);
    assert.match(result.stdout, /the\s+author's conversation is not part of the review/);
    assert.match(result.stdout, /## Declared behavior\nx is exported and holds 1\./);
    assert.match(result.stdout, /## Verification\nA test reads x\./);
    assert.match(result.stdout, /- Q: What does x hold\?\n  A: The number 1\. \(source: human\)/);
    assert.match(result.stdout, /## Checklist \(skills\/review\/SKILL\.md\)\nskills\/review\/SKILL\.md is missing/);
    assert.match(result.stdout, /Write it to \.harness\/reviews\/feat-001\.md/);
    assert.match(result.stdout, /Reviewer: <fresh session\|subagent\|person>/);
    assert.match(result.stdout, /## Diff \(git diff [0-9a-f]{7}\.\.HEAD — the merge-base with master\)/);
    assert.match(result.stdout, /\+\+\+ b\/src\/app\.js\n@@ -0,0 \+1 @@\n\+export const x = 1;/);
    assert.doesNotMatch(result.stdout, /NOTE: .*uncommitted/);

    // The shipped skill's checklist is printed when the skill is there; uncommitted code is named, not shown.
    write(root, "skills/review/SKILL.md", "---\nname: review\ndescription: d\n---\n# Review\n\n## Quick Reference\n\n- [ ] Diff matches the behavior\n");
    write(root, "src/later.js", "export const y = 2;\n");
    result = run(root, "review", ["feat-001"]);
    assert.match(result.stdout, /## Checklist \(skills\/review\/SKILL\.md\)\n- \[ \] Diff matches the behavior/);
    assert.match(result.stdout, /NOTE: 2 uncommitted change\(s\) are not in the diff below[^\n]*\n  skills\/review\/SKILL\.md\n  src\/later\.js/);
    assert.doesNotMatch(result.stdout, /export const y/);

    assert.equal(run(root, "review", []).exit, 1);
    assert.match(run(root, "review", ["feat-404"]).stderr, /feature feat-404 not found/);
  } finally {
    cleanup(root);
  }
});

test("verify-feature: refuses without a review file, before any layer runs, naming the file (feat-066)", () => {
  const { root } = reviewFixture();
  try {
    const declarations = JSON.parse(readFileSync(path.join(root, "feature_list.json"), "utf8"));
    declarations.features[0].layers = [{ label: "L", cmd: `${NODE} -e "require('fs').writeFileSync('layer-ran.txt','x')"`, repair: "r" }];
    writeDeclarations(root, declarations.features);
    commitAll(root, "layer that leaves a marker");
    const result = run(root, "verify-feature", ["feat-001"]);
    assert.equal(result.exit, 1, result.output);
    assert.match(result.stdout, /\[FAIL\] \.harness\/reviews\/feat-001\.md is missing — feat-001 has not been reviewed by a context that did not write it/);
    assert.match(result.stdout, /run npm run review -- feat-001/);
    assert.match(result.stdout, /--skip-review/);
    assert.equal(existsSync(path.join(root, "layer-ran.txt")), false, "no layer may run without a review");
    assert.equal(readEvidence(root).state, "active");
  } finally {
    cleanup(root);
  }
});

test("verify-feature: an open finding, a malformed review or an unknown fixed commit refuses, naming them (feat-066)", () => {
  const { root } = reviewFixture();
  try {
    write(root, ".harness/reviews/feat-001.md", "Reviewer: fresh session\n\n## Findings\n\n- [open] src/app.js:1 — x should be const-checked\n- [accepted: out of scope] naming\n");
    let result = run(root, "verify-feature", ["feat-001"]);
    assert.equal(result.exit, 1, result.output);
    assert.match(result.stdout, /\[FAIL\] \.harness\/reviews\/feat-001\.md has 1 open finding\(s\)/);
    assert.match(result.stdout, /line 5: src\/app\.js:1 — x should be const-checked/);
    assert.doesNotMatch(result.stdout, /line 6/);

    write(root, ".harness/reviews/feat-001.md", "Reviewer: fresh session\n\n## Findings\n\n- [fixed abcdef1] src/app.js:1 — x\n");
    result = run(root, "verify-feature", ["feat-001"]);
    assert.equal(result.exit, 1, result.output);
    assert.match(result.stdout, /line 5: src\/app\.js:1 — x \(fixed in abcdef1, which is not a commit in this repository\)/);

    write(root, ".harness/reviews/feat-001.md", "Reviewer: my friend\n\n## Findings\n\n- looks fine\n");
    result = run(root, "verify-feature", ["feat-001"]);
    assert.equal(result.exit, 1, result.output);
    assert.match(result.stdout, /\[FAIL\] \.harness\/reviews\/feat-001\.md is not a valid review:/);
    assert.match(result.stdout, /reviewer "my friend" is not one of: fresh session, subagent, person/);
    assert.match(result.stdout, /line 5: a finding starts with \[fixed <commit>\], \[accepted: <reason>\] or \[open\]/);
    assert.equal(readEvidence(root).state, "active");
  } finally {
    cleanup(root);
  }
});

test("verify-feature: passes when every finding is fixed or accepted, or there is none, and records the reviewer (feat-066)", () => {
  const { root, codeCommit } = reviewFixture();
  try {
    // An uncommitted review file is bookkeeping: it does not make the tree dirty.
    write(root, ".harness/reviews/feat-001.md", `Reviewer: person — the maintainer\n\n## Findings\n\n- [fixed ${codeCommit}] src/app.js:1 — x was 2\n  The behavior says 1.\n- [accepted: the name is the declared one] x is a short name\n`);
    let result = run(root, "verify-feature", ["feat-001"]);
    assert.equal(result.exit, 0, result.output);
    let { state, evidence } = readEvidence(root);
    assert.equal(state, "passing");
    assert.equal(evidence.bound, true);
    assert.deepEqual(evidence.review, { file: ".harness/reviews/feat-001.md", reviewer: "person" });

    write(root, ".harness/reviews/feat-001.md", SETTLED_REVIEW);
    result = run(root, "verify-feature", ["feat-001"]);
    assert.equal(result.exit, 0, result.output);
    ({ evidence } = readEvidence(root));
    assert.deepEqual(evidence.review, { file: ".harness/reviews/feat-001.md", reviewer: "subagent" });
    assert.doesNotMatch(run(root, "brief").stdout, /review: skipped/);
  } finally {
    cleanup(root);
  }
});

test("verify-feature --skip-review: passes without a review, records review: skipped, and the brief shows it (feat-066)", () => {
  const { root } = reviewFixture();
  try {
    const result = run(root, "verify-feature", ["feat-001", "--skip-review"]);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /evidence records review: skipped/);
    const { state, evidence } = readEvidence(root);
    assert.equal(state, "passing");
    assert.equal(evidence.review, "skipped");
    assert.match(run(root, "brief").stdout, /review: skipped \(passed with verify-feature --skip-review, no fresh-context review\): feat-001/);
  } finally {
    cleanup(root);
  }
});

test("evidence-check: a review file committed after the evidence commit is bookkeeping (feat-066)", () => {
  const { root, codeCommit } = reviewFixture();
  try {
    markPassing(root, "feat-001", codeCommit);
    write(root, ".harness/reviews/feat-001.md", SETTLED_REVIEW);
    commitAll(root, "record evidence and the review");
    const result = run(root, "evidence-check");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /Evidence matches the merged code for feat-001/);
  } finally {
    cleanup(root);
  }
});

test("verify-feature: an open finding in a numbered, + or nested list item still refuses (feat-066)", () => {
  const { root } = reviewFixture();
  try {
    write(root, ".harness/reviews/feat-001.md", "Reviewer: subagent\n\n## Findings\n\n1. [open] numbered\n+ [open] plus\n- [accepted: declared] top\n  - [open] nested\n");
    const result = run(root, "verify-feature", ["feat-001"]);
    assert.equal(result.exit, 1, result.output);
    assert.match(result.stdout, /has 3 open finding\(s\)/);
    assert.match(result.stdout, /line 5: numbered\n\s+line 6: plus\n\s+line 8: nested/);
    assert.equal(readEvidence(root).state, "active");
  } finally {
    cleanup(root);
  }
});

test("verify-feature: the evidence records the review the gate checked, even if a layer deletes the file (feat-066)", () => {
  const { root } = reviewFixture();
  try {
    const declarations = JSON.parse(readFileSync(path.join(root, "feature_list.json"), "utf8"));
    declarations.features[0].layers = [{ label: "L", cmd: `${NODE} -e "require('fs').rmSync('.harness/reviews/feat-001.md')"`, repair: "r" }];
    writeDeclarations(root, declarations.features);
    commitAll(root, "a layer that deletes the review");
    write(root, ".harness/reviews/feat-001.md", SETTLED_REVIEW);
    const result = run(root, "verify-feature", ["feat-001"]);
    assert.equal(result.exit, 0, result.output);
    assert.deepEqual(readEvidence(root).evidence.review, { file: ".harness/reviews/feat-001.md", reviewer: "subagent" });
  } finally {
    cleanup(root);
  }
});

test("evidence-check: a reviewed feature's review must be committed and still settled at HEAD (feat-066)", () => {
  const { root, codeCommit } = reviewFixture();
  const reviewedEvidence = JSON.stringify({ summary: "All verification layers passed", commit: codeCommit, bound: true, checksHash: "x", layers: [], review: { file: ".harness/reviews/feat-001.md", reviewer: "subagent" } });
  try {
    write(root, ".harness/state/feat-001.json", `${JSON.stringify({ state: "passing", evidence: reviewedEvidence }, null, 2)}\n`);
    commitAll(root, "record evidence without the review");
    let result = run(root, "evidence-check");
    assert.equal(result.exit, 1, result.output);
    assert.match(result.output, /feat-001: \.harness\/reviews\/feat-001\.md is not committed — commit the review with the feature/);

    write(root, ".harness/reviews/feat-001.md", "Reviewer: subagent\n\n## Findings\n\n- [open] reopened after the gate\n");
    commitAll(root, "reopen a finding");
    result = run(root, "evidence-check");
    assert.equal(result.exit, 1, result.output);
    assert.match(result.output, /feat-001: \.harness\/reviews\/feat-001\.md has 1 open finding\(s\)/);

    write(root, ".harness/reviews/feat-001.md", `Reviewer: subagent\n\n## Findings\n\n- [fixed ${codeCommit}] settled\n`);
    commitAll(root, "settle it");
    result = run(root, "evidence-check");
    assert.equal(result.exit, 0, result.output);
  } finally {
    cleanup(root);
  }
});

test("review: outside git, or with no default-branch base, prints the brief and says why there is no diff (feat-066)", () => {
  const noGit = splitFeatureFixture([evidenceFeature({ state: "active" })]);
  const { root: noBase } = reviewFixture();
  try {
    let result = run(noGit, "review", ["feat-001"]);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /## Declared behavior/);
    assert.match(result.stdout, /## Diff\nNot a git repository: no diff to show\./);

    git(noBase, "branch", "-q", "-m", "master", "trunk");
    write(noBase, "src/later.js", "export const y = 2;\n");
    result = run(noBase, "review", ["feat-001"]);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /NOTE: 1 uncommitted change\(s\) are not in the diff below[^\n]*\n  src\/later\.js/);
    assert.match(result.stdout, /## Diff\nNo default-branch base found/);
  } finally {
    cleanup(noGit);
    cleanup(noBase);
  }
});

function oneFeatureRepo(layers) {
  const root = fixture();
  write(root, "feature_list.json", `${JSON.stringify({ features: [{ id: "feat-001", name: "One", behavior: "b", verification: "v", dependencies: [], layers }] }, null, 2)}\n`);
  for (const args of [["init", "-q"], ["config", "user.name", "Test"], ["config", "user.email", "test@example.com"], ["add", "-A"], ["commit", "-qm", "fixture"]]) {
    spawnSync("git", args, { cwd: root });
  }
  return root;
}

test("verify-feature: HEAD moving while the layers run fails instead of naming an untested commit (#106)", () => {
  const root = oneFeatureRepo([
    { label: "Commits", cmd: `git -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m untested && ${NODE} -e "console.log('[PASS] ok')"`, repair: "r" },
  ]);
  try {
    const result = run(root, "verify-feature", ["feat-001", "--skip-review"]);
    assert.equal(result.exit, 1, result.output);
    assert.match(result.stdout, /HEAD moved from \w+ to \w+ while the layers ran/);
    assert.ok(!existsSync(path.join(root, ".harness", "state", "feat-001.json")), "no evidence recorded");
  } finally {
    cleanup(root);
  }
});

test("verify-feature: a feature with no layers fails instead of being recorded passing (#109)", () => {
  const root = oneFeatureRepo([]);
  try {
    const result = run(root, "verify-feature", ["feat-001"]);
    assert.equal(result.exit, 1, result.output);
    assert.match(result.stdout, /declares no verification layers/);
    assert.ok(!existsSync(path.join(root, ".harness", "state", "feat-001.json")), "no evidence recorded");
  } finally {
    cleanup(root);
  }
});

test("evidence-check: code edited inside a merge commit after the evidence commit fails (#124)", () => {
  const { root, evidenceCommit } = evidenceFixture();
  try {
    markPassing(root, "feat-001", evidenceCommit);
    commitAll(root, "record evidence");
    git(root, "checkout", "-q", "master");
    write(root, "src/master-only.js", "1\n");
    commitAll(root, "master moves on");
    git(root, "checkout", "-q", "work");
    git(root, "merge", "-q", "--no-commit", "--no-ff", "master");
    write(root, "src/app.js", "export const x = 2; // edited during the merge\n");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "merge master, with an edit");
    const result = run(root, "evidence-check");
    assert.equal(result.exit, 1, result.output);
    assert.match(result.output, /src\/app\.js/);
    assert.doesNotMatch(result.output, /master-only/);
  } finally {
    cleanup(root);
  }
});
