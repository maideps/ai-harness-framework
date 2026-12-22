import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { RUNNER, fixture, write, run, cleanup, splitFeatureFixture, featureListFixture, evidenceFeature, git, commitAll, SCOPE_STEPS, scopeFixture, ran, SETTLED_REVIEW } from "./framework-check-helpers.mjs";

test("verify-all: skips cleanly when the optional component is absent", () => {
  const root = fixture();
  try {
    const result = run(root, "verify-all");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /\[SKIP\] Multi-repo component not activated/);
  } finally {
    cleanup(root);
  }
});

// #24: the multi-repo component's own verify-all can be present but have verified nothing
// yet (e.g. only the untouched example scaffold). It signals that with a reserved exit code
// (42) rather than a silent exit 0, so this runner reports it as SKIP, not a pass.
test("verify-all: a reserved exit code from the script is reported as SKIP, not a silent pass", () => {
  const root = fixture();
  try {
    write(root, "scripts/verify-all.mjs", "process.exit(42);\n");
    const result = run(root, "verify-all");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /\[SKIP\] verify-all ran but nothing was verified yet/);
  } finally {
    cleanup(root);
  }
});

test("verify-all: a real failure (any other non-zero exit) still fails the layer", () => {
  const root = fixture();
  try {
    write(root, "scripts/verify-all.mjs", "process.exit(1);\n");
    const result = run(root, "verify-all");
    assert.equal(result.exit, 1, result.output);
    assert.match(result.stdout, /\[FAIL\] verify-all failed \(exit 1\)/);
  } finally {
    cleanup(root);
  }
});

test("verify-all: accepts an ESM root script in a module-typed adopter", () => {
  const root = fixture();
  try {
    write(root, "package.json", JSON.stringify({ type: "module" }));
    write(root, "scripts/verify-all.mjs", "console.log('ESM root script');\n");
    const result = run(root, "verify-all");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /ESM root script/);
  } finally {
    cleanup(root);
  }
});

test("e2e: adopter CI skips the framework adoption matrix", () => {
  const root = fixture();
  try {
    const result = run(root, "e2e", [], { CW_SKIP_ADOPTION_MATRIX: "1" });
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /\[SKIP\] Adoption matrix is reserved for framework repository CI/);
  } finally {
    cleanup(root);
  }
});

// ---- feat-029: harness self-tests leave an adopter's per-feature path ------
//
// A fixture is an adopter unless its manifest sets frameworkRepository: true. Its
// .harness/selftest/ holds a failing *.selftest.mjs, so a mode that runs the harness self-tests fails
// and one that skips them passes; its scripts/adoption-matrix.mjs is a stub that only prints a
// marker. The matrix runs
// this suite inside adoption cells (CW_ADOPTION_CELL=1), and CI may set CW_SKIP_ADOPTION_MATRIX,
// so the tests that depend on their absence unset both. node:test marks this file's process with
// NODE_TEST_CONTEXT, and a nested `node --test` that inherits it skips every file and exits 0, so
// the tests that need the fixture's self-test to really run unset it too.

const MATRIX_VARS = ["CW_ADOPTION_CELL", "CW_SKIP_ADOPTION_MATRIX"];

const NESTED_TEST_VARS = ["NODE_TEST_CONTEXT"];

function selfTestFixture({ framework = false, failing = true, failingSmoke = false } = {}) {
  const root = fixture();
  write(root, "feature_list.json", `${JSON.stringify({ features: [] }, null, 2)}\n`);
  write(
    root,
    "tests/harness.test.mjs",
    `import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("product test", () => assert.equal(1, 1));\n`,
  );
  write(
    root,
    ".harness/selftest/harness.selftest.mjs",
    `import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("harness self-test", () => assert.equal(1, ${failing ? 2 : 1}));\n`,
  );
  write(
    root,
    ".harness/selftest/environment.smoke.mjs",
    `import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("smoke test ran", () => assert.equal(1, ${failingSmoke ? 2 : 1}));\n`,
  );
  write(root, "scripts/adoption-matrix.mjs", "console.log('STUB ADOPTION MATRIX RAN');\n");
  if (framework) {
    write(root, ".harness/manifest.json", `${JSON.stringify({ frameworkRepository: true }, null, 2)}\n`);
  }
  return root;
}

test("test: in an adopter the layer checks the feature graph but does not run the harness self-tests", () => {
  const root = selfTestFixture();
  try {
    const result = run(root, "test", [], {}, { unset: NESTED_TEST_VARS });
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /PASS: Feature dependency graph and WIP contract are valid/);
    assert.match(result.stdout, /NOTE: harness self-tests are not part of this layer/);
    assert.doesNotMatch(result.output, /Runner unit tests|runner unit tests failed/);
  } finally {
    cleanup(root);
  }
});

test("test: in the framework repository the layer still runs the harness self-tests", () => {
  const root = selfTestFixture({ framework: true });
  try {
    const result = run(root, "test", [], {}, { unset: NESTED_TEST_VARS });
    assert.equal(result.exit, 1, result.output);
    assert.match(result.output, /FAIL: runner unit tests failed/);
  } finally {
    cleanup(root);
  }
});

test("selftest: runs only the smoke test by default and every self-test with --full; either fails on a failing test (feat-063)", () => {
  const failingFull = selfTestFixture();
  const failingSmoke = selfTestFixture({ failing: false, failingSmoke: true });
  const passing = selfTestFixture({ failing: false });
  try {
    let result = run(failingFull, "selftest", [], {}, { unset: NESTED_TEST_VARS });
    assert.equal(result.exit, 0, "the failing *.selftest.mjs is not part of the smoke test");
    assert.match(result.stdout, /environment smoke test \(1 file; selftest --full runs the whole suite\)/);
    assert.match(result.stdout, /smoke test ran/);
    assert.doesNotMatch(result.stdout, /harness self-test/);

    result = run(failingFull, "selftest", ["--full"], {}, { unset: NESTED_TEST_VARS });
    assert.equal(result.exit, 1, result.output);
    assert.match(result.stdout, /full suite \(2 files\)/);
    assert.match(result.output, /FAIL: runner unit tests failed/);
    assert.doesNotMatch(result.output, /product test/);

    result = run(failingSmoke, "selftest", [], {}, { unset: NESTED_TEST_VARS });
    assert.equal(result.exit, 1, result.output);

    result = run(passing, "selftest", ["--full"], {}, { unset: NESTED_TEST_VARS });
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /PASS: Runner unit tests pass/);

    result = run(passing, "selftest", ["--quick"]);
    assert.equal(result.exit, 1);
    assert.match(result.output, /usage: node scripts\/framework-check\.mjs selftest \[--full\]/);
  } finally {
    cleanup(failingFull);
    cleanup(failingSmoke);
    cleanup(passing);
  }
});

test("node --test discovers product tests without discovering harness self-tests", () => {
  const root = fixture();
  try {
    write(root, "tests/product.test.mjs", `import { test } from "node:test";\ntest("product test", () => {});\n`);
    write(root, ".harness/selftest/harness.selftest.mjs", `import { test } from "node:test";\ntest("harness self-test", () => { throw new Error("should not run"); });\n`);
    write(root, ".harness/selftest/environment.smoke.mjs", `import { test } from "node:test";\ntest("harness smoke test", () => { throw new Error("should not run"); });\n`);
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(process.execPath, ["--test"], { cwd: root, encoding: "utf8", env });
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    assert.match(result.stdout, /product test/);
    assert.doesNotMatch(result.stdout, /harness self-test/);
  } finally {
    cleanup(root);
  }
});

test("selftest: reports SKIP when there are no harness self-tests", () => {
  const root = fixture();
  try {
    const result = run(root, "selftest");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /\[SKIP\] No harness self-tests found/);
  } finally {
    cleanup(root);
  }
});

test("verify-chain: an adopter and the framework repository run the environment smoke test once per session (./init.sh, feat-063, feat-076)", () => {
  const adopterRoot = selfTestFixture({ failingSmoke: true });
  const passingAdopter = selfTestFixture(); // its full suite fails, its smoke test passes
  const frameworkRoot = selfTestFixture({ framework: true });
  try {
    const adopterRun = run(adopterRoot, "verify-chain", [], {}, { unset: NESTED_TEST_VARS });
    assert.equal(adopterRun.exit, 1, adopterRun.output);
    assert.match(adopterRun.stdout, /^harness environment smoke test … \[FAIL\]/m);
    assert.match(adopterRun.output, /FAIL: runner unit tests failed/);
    const passingRun = run(passingAdopter, "verify-chain", [], {}, { unset: NESTED_TEST_VARS });
    assert.equal(passingRun.exit, 0, "only the smoke test runs at session start");
    cleanup(passingAdopter);
    // So does the framework repository since feat-076; its full suite, which fails here, stays
    // in the test layer.
    const frameworkRun = run(frameworkRoot, "verify-chain", [], {}, { unset: NESTED_TEST_VARS });
    assert.equal(frameworkRun.exit, 0, frameworkRun.output);
    assert.match(frameworkRun.stdout, /^harness environment smoke test … \[PASS\]/m);
  } finally {
    cleanup(adopterRoot);
    cleanup(frameworkRoot);
  }
});

test("e2e: an adopter reports SKIP instead of running the framework's adoption matrix", () => {
  const root = selfTestFixture();
  try {
    const result = run(root, "e2e", [], {}, { unset: MATRIX_VARS });
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /\[SKIP\] No end-to-end tests configured/);
    assert.doesNotMatch(result.stdout, /STUB ADOPTION MATRIX RAN/);
  } finally {
    cleanup(root);
  }
});

test("e2e: the framework repository still runs its adoption matrix", () => {
  const root = selfTestFixture({ framework: true });
  try {
    const result = run(root, "e2e", [], {}, { unset: MATRIX_VARS });
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /STUB ADOPTION MATRIX RAN/);
  } finally {
    cleanup(root);
  }
});

// #97: pytest exits 5 when it collects no tests; run-layer reported that as PASS, so a
// layer that verified nothing counted as verified. A stub uv exits 5 for the run (ending in
// -q) and 0 for the availability probes (ending in --version).
test("run-layer: a python test layer whose pytest collects no tests reports SKIP, not PASS (#97)", () => {
  const root = fixture();
  const bin = fixture();
  try {
    write(root, "pyproject.toml", "[project]\nname = \"x\"\n");
    write(root, "uv.lock", "");
    if (process.platform === "win32") {
      writeFileSync(path.join(bin, "uv.cmd"), "@echo off\r\nset last=\r\nfor %%a in (%*) do set last=%%~a\r\nif \"%last%\"==\"-q\" exit /b 5\r\nexit /b 0\r\n");
    } else {
      writeFileSync(path.join(bin, "uv"), "#!/bin/sh\nfor a in \"$@\"; do last=$a; done\n[ \"$last\" = \"-q\" ] && exit 5\nexit 0\n", { mode: 0o755 });
    }
    const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === "path") ?? "PATH";
    const result = run(root, "run-layer", ["test"], { [pathKey]: `${bin}${path.delimiter}${process.env[pathKey] ?? ""}` });
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /\[SKIP\] Layer 2: Runtime Tests: pytest collected no tests \(uv run python -m pytest -q\)/);
    assert.doesNotMatch(result.stdout, /\[PASS\]/);
    for (const [summary, verdict] of [["1 skipped", "SKIP"], ["1 passed, 1 skipped", "PASS"]]) {
      const windows = process.platform === "win32";
      writeFileSync(path.join(bin, windows ? "uv.cmd" : "uv"), (windows ? "@echo off\r\n" : "#!/bin/sh\n") + `echo ${summary} in 0.01s\n`);
      const reported = run(root, "run-layer", ["test"], { [pathKey]: `${bin}${path.delimiter}${process.env[pathKey] ?? ""}` });
      assert.equal(reported.exit, 0, reported.output);
      assert.ok(reported.stdout.includes(`[${verdict}] Layer 2`), reported.output);
    }
  } finally {
    cleanup(root);
    cleanup(bin);
  }
});

test("check chain: a failing architecture rule stops npm run check before the later layers (feat-040)", () => {
  const root = featureListFixture([]);
  try {
    write(root, ".harness/arch-rules.json", JSON.stringify({
      rules: [{ id: "arch-x", description: "always fails", check: "node -e \"console.log('nope')\"", expect: "^PASS", what: "w", why: "y", fix: "f" }],
    }));
    const runner = RUNNER.replace(/\\/g, "/");
    write(root, "package.json", `${JSON.stringify({
      name: "x",
      scripts: {
        lint: "node -e \"console.log('lint ran')\"",
        "check-arch": `node "${runner}" check-arch`,
        test: "node -e \"console.log('TEST LAYER RAN')\"",
        check: "npm run lint && npm run check-arch && npm run test",
      },
    }, null, 2)}\n`);
    const result = spawnSync("npm run check", { cwd: root, encoding: "utf8", shell: true });
    const output = `${result.stdout}${result.stderr}`;
    assert.notEqual(result.status, 0, output);
    assert.match(output, /lint ran/);
    assert.match(output, /\[FAIL\] w/);
    assert.doesNotMatch(output, /TEST LAYER RAN/);
  } finally {
    cleanup(root);
  }
});

test("check: a docs-only change runs lint and reports the other steps as SKIP, never PASS (feat-056)", () => {
  const root = scopeFixture();
  try {
    write(root, "README.md", "# X\n\nMore.\n");
    write(root, "docs/demo/clip.gif", "binary");
    commitAll(root, "docs");
    write(root, "DECISIONS.md", "# Decisions\n"); // uncommitted docs count too
    const result = run(root, "check");
    assert.equal(result.exit, 0, result.output);
    assert.deepEqual(ran(result.output), ["lint"]);
    assert.match(result.output, /check scope: docs-only change \(3 file\(s\) against master\)/);
    for (const step of ["typecheck", "test", "build"]) {
      assert.match(result.output, new RegExp(`\\[SKIP\\] npm run ${step} — docs-only change \\(not verified\\)`));
    }
    assert.doesNotMatch(result.output, /\[PASS\]/);
  } finally {
    cleanup(root);
  }
});

test("check: code, a SKILL.md or a template next to docs runs every step (feat-056)", () => {
  for (const extra of ["src/app.js", "skills/x/SKILL.md", "templates/docs/USAGE.md"]) {
    const root = scopeFixture();
    try {
      write(root, "README.md", "# X\n\nMore.\n");
      write(root, extra, "changed\n");
      const result = run(root, "check");
      assert.equal(result.exit, 0, result.output);
      assert.deepEqual(ran(result.output), SCOPE_STEPS, extra);
      assert.match(result.output, /check scope: full \(1 non-documentation file\(s\) changed\)/, extra);
    } finally {
      cleanup(root);
    }
  }
});

test("check: --full, HARNESS_CHECK_FULL=1, no changes and no base each run every step (feat-056)", () => {
  const root = scopeFixture();
  try {
    let result = run(root, "check");
    assert.deepEqual(ran(result.output), SCOPE_STEPS);
    assert.match(result.output, /full \(no changed files\)/);

    write(root, "README.md", "# X\n\nMore.\n");
    result = run(root, "check", ["--full"]);
    assert.deepEqual(ran(result.output), SCOPE_STEPS);
    assert.match(result.output, /full \(--full\)/);
    result = run(root, "check", [], { HARNESS_CHECK_FULL: "1" });
    assert.deepEqual(ran(result.output), SCOPE_STEPS);

    git(root, "branch", "-m", "master", "trunk");
    result = run(root, "check");
    assert.deepEqual(ran(result.output), SCOPE_STEPS);
    assert.match(result.output, /full \(no default-branch base to compare with\)/);
  } finally {
    cleanup(root);
  }
});

test("check: a failing lint fails a docs-only check; a missing check-full fails clearly (feat-056)", () => {
  let root = scopeFixture({ failingLint: true });
  try {
    write(root, "README.md", "# X\n\nMore.\n");
    const result = run(root, "check");
    assert.notEqual(result.exit, 0);
    assert.match(result.output, /check scope: docs-only change/);
    assert.deepEqual(ran(result.output), ["lint"]);
    assert.doesNotMatch(result.output, /\[SKIP\]/);
  } finally {
    cleanup(root);
  }
  root = scopeFixture();
  try {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
    delete pkg.scripts["check-full"];
    write(root, "package.json", JSON.stringify(pkg));
    const result = run(root, "check");
    assert.equal(result.exit, 1);
    assert.match(result.output, /check needs a "check-full" script/);
  } finally {
    cleanup(root);
  }
});

test("lint: review files must name a reviewer, list findings with a mark or say none, and name a declared feature (feat-066)", () => {
  const root = splitFeatureFixture([evidenceFeature()]);
  try {
    assert.equal(run(root, "lint:reviews").exit, 0, "no reviews folder, nothing to check");
    write(root, ".harness/reviews/feat-001.md", "# Review of feat-001\n\nReviewer: fresh session\n\n## Findings\n\n- none\n\n## Notes\n\n- not a finding\n");
    let result = run(root, "lint:reviews");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /Review files are well-formed \(1\)/);
    const cases = [
      ["## Findings\n\nnone\n", /no "Reviewer: <fresh session\|subagent\|person>" line/],
      ["Reviewer: a bot\n\n## Findings\n\nnone\n", /reviewer "a bot" is not one of/],
      ["Reviewer: subagent\n", /no "## Findings" section/],
      ["Reviewer: subagent\n\n## Findings\n\n", /"## Findings" lists no finding/],
      ["Reviewer: subagent\n\n## Findings\n\n- [fixed] it\n", /line 5: \[fixed\] needs the commit/],
      ["Reviewer: subagent\n\n## Findings\n\n- [accepted] it\n", /line 5: \[accepted\] needs the reason/],
      ["Reviewer: subagent\n\n## Findings\n\n- [maybe] it\n", /line 5: a finding starts with/],
      // Shapes the review's own fresh-context reviewer found the first parser let through.
      ["Reviewer: subagent\n\n## Findings\n\n1. looks fine\n", /line 5: a finding starts with/],
      ["Reviewer: subagent\n\n## Findings\n\n- [openly] x\n", /line 5: a finding starts with/],
      ["Reviewer: subagent\n\n## Findings\n\n- [open: soon] x\n", /line 5: a finding starts with/],
      ["Reviewer: subagent\n\n## Findings\n\n- [accepted fine] x\n", /line 5: \[accepted\] needs the reason/],
      ["Reviewer: subagent\n\n## Findings\n\nnone\n- [open] x\n", /line 5: none stands alone/],
      ["Reviewer: subagent-of-the-author\n\n## Findings\n\nnone\n", /reviewer "subagent-of-the-author" is not one of/],
      ["Reviewer: person who skimmed it\n\n## Findings\n\nnone\n", /reviewer "person who skimmed it" is not one of/],
    ];
    for (const [text, message] of cases) {
      write(root, ".harness/reviews/feat-001.md", text);
      result = run(root, "lint:reviews");
      assert.equal(result.exit, 1, text);
      assert.match(result.output, /\.harness\/reviews\/feat-001\.md: /);
      assert.match(result.output, message);
    }
    write(root, ".harness/reviews/feat-001.md", SETTLED_REVIEW);
    write(root, ".harness/reviews/feat-009.md", SETTLED_REVIEW);
    result = run(root, "lint:reviews");
    assert.equal(result.exit, 1);
    assert.match(result.output, /\.harness\/reviews\/feat-009\.md: feat-009 is not a feature declared in feature_list\.json/);
  } finally {
    cleanup(root);
  }
});

test("run-layer: a script that runs real commands and also delegates to another layer still runs (#119)", () => {
  const root = fixture();
  write(root, "package.json", `${JSON.stringify({ scripts: {
    test: "node -e \"console.log('REAL TESTS RAN')\" && node scripts/framework-check.mjs run-layer e2e",
    lint: "node scripts/framework-check.mjs run-layer lint",
  } }, null, 2)}\n`);
  try {
    const delegated = run(root, "run-layer", ["lint"]);
    assert.equal(delegated.exit, 0, delegated.output);
    assert.match(delegated.stdout, /\[SKIP\] layer script delegates back to the harness runner/);
    const mixed = run(root, "run-layer", ["test"]);
    assert.match(mixed.output, /REAL TESTS RAN/);
  } finally {
    cleanup(root);
  }
});

// ---- feat-075 (D-080): the adoption matrix runs only for a change that touches adoption ----
//
// A framework repository on master (stub matrix, an adoption script, a template and product
// code) with a branch `work`. CI, HARNESS_CHECK_FULL and the matrix guards are unset, so each
// test sees only the variables it passes.

const E2E_UNSET = ["CI", ...MATRIX_VARS];

function e2eScopeFixture() {
  const root = selfTestFixture({ framework: true, failing: false });
  const runner = RUNNER.replace(/\\/g, "/");
  const scripts = { check: `node "${runner}" check`, "check-full": "npm run e2e", e2e: `node "${runner}" e2e` };
  write(root, "package.json", `${JSON.stringify({ name: "x", private: true, scripts }, null, 2)}\n`);
  write(root, "scripts/create-harness.mjs", "// create\n");
  write(root, "templates/README.md", "# Template\n");
  write(root, "src/app.js", "1\n");
  git(root, "init", "-q", "-b", "master");
  git(root, "config", "user.email", "test@example.com");
  git(root, "config", "user.name", "Test");
  commitAll(root, "base");
  git(root, "checkout", "-q", "-b", "work");
  return root;
}

function matrixRan(result) {
  return result.stdout.includes("STUB ADOPTION MATRIX RAN");
}

test("e2e: the adoption matrix runs when the branch changes an adoption file, committed, uncommitted or untracked (feat-075)", () => {
  const cases = [
    ["scripts/create-harness.mjs", "commit"],
    [".harness/manifest.json", "commit"],
    ["templates/README.md", "edit"],
    ["scripts/stack-detect.mjs", "untracked"],
    ["templates/docs/NEW.md", "untracked"],
  ];
  for (const [file, how] of cases) {
    const root = e2eScopeFixture();
    try {
      const content = file === ".harness/manifest.json" ? `${JSON.stringify({ frameworkRepository: true, version: "2" }, null, 2)}\n` : "changed\n";
      write(root, file, content);
      if (how === "commit") commitAll(root, `change ${file}`);
      const result = run(root, "e2e", [], {}, { unset: E2E_UNSET });
      assert.equal(result.exit, 0, result.output);
      assert.ok(matrixRan(result), `${file} (${how}): ${result.output}`);
      assert.ok(result.stdout.includes(`Adoption matrix runs: 1 adoption file(s) changed against master, first ${file}`), result.output);
    } finally {
      cleanup(root);
    }
  }
});

test("e2e: a change that touches no adoption file reports the matrix as SKIP with its reason (feat-075)", () => {
  const root = e2eScopeFixture();
  try {
    let result = run(root, "e2e", [], {}, { unset: E2E_UNSET });
    assert.equal(result.exit, 0, result.output);
    assert.ok(!matrixRan(result), result.output);
    assert.match(result.stdout, /\[SKIP\] Adoption matrix — no adoption file changed against master \(0 changed file\(s\);/);

    write(root, "src/app.js", "2\n");
    write(root, "scripts/framework-check-like.mjs", "x\n");
    commitAll(root, "product code");
    write(root, "README.md", "# X\n");
    result = run(root, "e2e", [], {}, { unset: E2E_UNSET });
    assert.equal(result.exit, 0, result.output);
    assert.ok(!matrixRan(result), result.output);
    assert.match(result.stdout, /\[SKIP\] Adoption matrix — no adoption file changed against master \(3 changed file\(s\); it runs for scripts\/create-harness\.mjs, .* or templates\/\) — npm run e2e -- --full runs it/);
  } finally {
    cleanup(root);
  }
});

test("e2e: --full, HARNESS_CHECK_FULL=1, CI and no base run the matrix; gate, CI=false and an unknown option do not (feat-075)", () => {
  const root = e2eScopeFixture();
  try {
    write(root, "src/app.js", "2\n");
    commitAll(root, "product code");
    const forced = [
      [["--full"], {}, "--full"],
      [[], { HARNESS_CHECK_FULL: "1" }, "HARNESS_CHECK_FULL=1"],
      [[], { CI: "true" }, "CI=true"],
    ];
    for (const [args, env, reason] of forced) {
      const result = run(root, "e2e", args, env, { unset: E2E_UNSET });
      assert.equal(result.exit, 0, result.output);
      assert.ok(matrixRan(result), `${reason}: ${result.output}`);
      assert.ok(result.stdout.includes(`Adoption matrix runs: ${reason}`), result.output);
    }
    for (const env of [{ HARNESS_CHECK_FULL: "gate" }, { CI: "false" }, { CI: "0" }]) {
      const result = run(root, "e2e", [], env, { unset: E2E_UNSET });
      assert.equal(result.exit, 0, result.output);
      assert.ok(!matrixRan(result), `${JSON.stringify(env)}: ${result.output}`);
    }
    const unknown = run(root, "e2e", ["--fast"], {}, { unset: E2E_UNSET });
    assert.equal(unknown.exit, 1, unknown.output);
    assert.match(unknown.output, /unknown e2e option --fast \(expected --full\)/);
    assert.ok(!matrixRan(unknown));

    git(root, "branch", "-m", "master", "trunk");
    const noBase = run(root, "e2e", [], {}, { unset: E2E_UNSET });
    assert.ok(matrixRan(noBase), noBase.output);
    assert.match(noBase.stdout, /Adoption matrix runs: no default-branch base to compare with/);
  } finally {
    cleanup(root);
  }
});

test("check: --full reaches the matrix; a plain check and verify-feature's HARNESS_CHECK_FULL=gate run the full chain but scope it (feat-075)", () => {
  const root = e2eScopeFixture();
  try {
    write(root, "src/app.js", "2\n");
    let result = run(root, "check", ["--full"], {}, { unset: E2E_UNSET });
    assert.equal(result.exit, 0, result.output);
    assert.ok(matrixRan(result), result.output);

    result = run(root, "check", [], {}, { unset: E2E_UNSET });
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /check scope: full \(1 non-documentation file\(s\) changed\)/);
    assert.ok(!matrixRan(result), result.output);
    assert.match(result.stdout, /\[SKIP\] Adoption matrix — no adoption file changed/);

    result = run(root, "check", [], { HARNESS_CHECK_FULL: "gate" }, { unset: E2E_UNSET });
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /check scope: full \(HARNESS_CHECK_FULL=gate\)/);
    assert.ok(!matrixRan(result), result.output);
  } finally {
    cleanup(root);
  }
});

test("e2e: moving a file out of templates/ counts as an adoption change, committed or not (feat-075 review)", () => {
  for (const commit of [true, false]) {
    const root = e2eScopeFixture();
    try {
      git(root, "mv", "templates/README.md", "MOVED.md");
      if (commit) commitAll(root, "move a template out");
      const result = run(root, "e2e", [], {}, { unset: E2E_UNSET });
      assert.equal(result.exit, 0, result.output);
      assert.ok(matrixRan(result), `commit=${commit}: ${result.output}`);
      assert.ok(result.stdout.includes("Adoption matrix runs: 1 adoption file(s) changed against master, first templates/README.md"), result.output);
    } finally {
      cleanup(root);
    }
  }
});

test("e2e: an adopter given an option still reports its SKIP, as before (feat-075 review)", () => {
  const root = selfTestFixture();
  try {
    const result = run(root, "e2e", ["--fast"], {}, { unset: E2E_UNSET });
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /\[SKIP\] No end-to-end tests configured/);
  } finally {
    cleanup(root);
  }
});
