import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { adopt, HARNESS_ROOT } from "../../scripts/create-harness.mjs";
import { normalizeFixtureScripts } from "../../scripts/adoption-matrix.mjs";
import { generateHarnessDocs } from "../../scripts/harness-docs.mjs";
import { cleanup, fixture, run, RUNNER, write } from "./framework-check-helpers.mjs";

// ---- feat-076 (D-081): what ./init.sh runs and prints when a session starts ----

// node --test marks its processes with NODE_TEST_CONTEXT, and a nested `node --test` that
// inherits it runs nothing; the others would make the e2e layer answer for another reason.
const UNSET = ["NODE_TEST_CONTEXT", "CI", "CW_ADOPTION_CELL", "CW_SKIP_ADOPTION_MATRIX"];
const INIT = { CW_INIT_SH: "1" };
const runner = RUNNER.replace(/\\/g, "/");

// A Node project whose checks are the given scripts, each the body of a small program.
function chainFixture(programs) {
  const root = fixture();
  const scripts = {};
  for (const [name, body] of Object.entries(programs)) {
    write(root, `${name}.mjs`, `${body}\n`);
    scripts[name] = `node ${name}.mjs`;
  }
  write(root, "package.json", `${JSON.stringify({ name: "x", private: true, scripts }, null, 2)}\n`);
  write(root, ".harness/selftest/environment.smoke.mjs", `import { test } from "node:test";\ntest("smoke test ran", () => {});\n`);
  return root;
}

const chain = (root) => run(root, "verify-chain", [], INIT, { unset: UNSET });

test("verify-chain: a passing step prints one line with result, duration and log; the log holds its full output (feat-076)", () => {
  const root = chainFixture({ lint: `console.log("lint detail"); console.error("lint note"); console.log("[PASS] lint");`, test: `console.log("test detail");` });
  try {
    const result = chain(root);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /^npm run lint … \[PASS\] \([\d.]+ m?s\) — full output: \.harness\/logs\/init\/01-npm-run-lint\.log$/m);
    assert.match(result.stdout, /^npm run test … \[PASS\] \([\d.]+ m?s\) — full output: \.harness\/logs\/init\/02-npm-run-test\.log$/m);
    assert.match(result.stdout, /^harness environment smoke test … \[PASS\] .*03-harness-environment-smoke-test\.log$/m);
    assert.doesNotMatch(result.output, /lint detail|lint note|test detail|smoke test ran/);
    assert.equal(result.stdout.trim().split("\n").length, 3, "one line per step and nothing else");

    const lintLog = readFileSync(path.join(root, ".harness/logs/init/01-npm-run-lint.log"), "utf8");
    for (const text of ["lint detail", "lint note", "[PASS] lint"]) assert.ok(lintLog.includes(text), text);
    assert.match(readFileSync(path.join(root, ".harness/logs/init/03-harness-environment-smoke-test.log"), "utf8"), /smoke test ran/);
    assert.equal(readFileSync(path.join(root, ".harness/logs/.gitignore"), "utf8").trim(), "*", "logs are never committed");
  } finally {
    cleanup(root);
  }
});

test("verify-chain: every [SKIP] and [WARN] line a step printed follows its line, from stdout and stderr (feat-076)", () => {
  const root = chainFixture({
    test: `console.log("PASS: unit"); console.log("  [SKIP] browser tests"); console.error("[WARN] slow disk"); console.log("[WARN] slow disk");`,
  });
  try {
    const result = chain(root);
    assert.equal(result.exit, 0, result.output);
    const lines = result.stdout.split(/\r?\n/);
    const step = lines.findIndex((line) => line.startsWith("npm run test … [PASS]"));
    assert.notEqual(step, -1, result.stdout);
    assert.deepEqual(lines.slice(step + 1, step + 4).sort(), ["  [SKIP] browser tests", "  [WARN] slow disk", "  [WARN] slow disk"]);
  } finally {
    cleanup(root);
  }
});

test("verify-chain: a step that only reports SKIP is SKIP, not PASS (feat-076)", () => {
  const root = chainFixture({ test: `console.log("[SKIP] no test tool configured");` });
  try {
    const result = chain(root);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /^npm run test … \[SKIP\]/m);
    assert.doesNotMatch(result.stdout, /npm run test … \[PASS\]/);
  } finally {
    cleanup(root);
  }
});

test("verify-chain: a failing step prints the last 40 lines of its output, stops the chain and exits non-zero (feat-076)", () => {
  const root = chainFixture({
    lint: `console.log("[WARN] early warning"); for (let i = 1; i <= 100; i += 1) console.log("line " + i + " of output"); process.exitCode = 3;`,
    test: `console.log("never");`,
  });
  try {
    const result = chain(root);
    assert.equal(result.exit, 1, result.output);
    assert.match(result.stdout, /^npm run lint … \[FAIL\] \(.*\) — full output: \.harness\/logs\/init\/01-npm-run-lint\.log$/m);
    assert.match(result.stdout, /^ {2}\[WARN\] early warning$/m);
    const tail = result.stdout.split(/\r?\n/).filter((line) => line.startsWith("  | "));
    assert.equal(tail.length, 40);
    assert.ok(tail.includes("  | line 100 of output"), result.stdout);
    assert.ok(!tail.includes("  | line 50 of output"), "older lines stay in the log");
    assert.doesNotMatch(result.stdout, /npm run test|smoke test/, "later steps do not run");
    assert.ok(readFileSync(path.join(root, ".harness/logs/init/01-npm-run-lint.log"), "utf8").includes("line 1 of output"));
  } finally {
    cleanup(root);
  }
});

test("verify-chain: the log folder holds only this start's logs (feat-076)", () => {
  const root = chainFixture({ lint: `console.log("[PASS] lint");`, test: `console.log("test");` });
  const logs = () => readdirSync(path.join(root, ".harness/logs/init")).sort();
  try {
    assert.equal(chain(root).exit, 0);
    assert.deepEqual(logs(), ["01-npm-run-lint.log", "02-npm-run-test.log", "03-harness-environment-smoke-test.log"]);
    write(root, "lint.mjs", "process.exitCode = 1;\n");
    assert.equal(chain(root).exit, 1);
    assert.deepEqual(logs(), ["01-npm-run-lint.log"], "an earlier start's logs would read as results of this one");
  } finally {
    cleanup(root);
  }
});

// A uv project, whose steps run without a shell. The stub uv is node itself under that name,
// with a preload that answers before node looks for a script: exit 5 for pytest, 0 otherwise.
function uvFixture() {
  const root = fixture();
  write(root, "pyproject.toml", "[project]\nname = \"x\"\n");
  write(root, "uv.lock", "");
  write(root, "bin/.keep", "");
  write(root, "stub-uv.cjs", `if (require("path").basename(process.argv0, ".exe") === "uv") process.exit(process.argv.includes("pytest") ? 5 : 0);\n`);
  write(root, ".harness/selftest/environment.smoke.mjs", `import { test } from "node:test";\ntest("smoke test ran", () => {});\n`);
  return root;
}
const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === "path") ?? "PATH";

test("verify-chain: a command that cannot start is FAIL with the system's error (feat-076)", () => {
  const root = uvFixture();
  try {
    const result = run(root, "verify-chain", [], { ...INIT, [pathKey]: path.join(root, "bin") }, { unset: UNSET });
    assert.equal(result.exit, 1, result.output);
    assert.match(result.stdout, /^uv run pytest -q … \[FAIL\]/m);
    assert.match(result.stdout, /^ {2}\| uv: .*ENOENT/m);
  } finally {
    cleanup(root);
  }
});

test("verify-chain: pytest collecting no tests (exit 5) is SKIP with its reason, and the chain goes on (feat-076, #97)", () => {
  const root = uvFixture();
  try {
    if (process.platform === "win32") copyFileSync(process.execPath, path.join(root, "bin", "uv.exe"));
    else symlinkSync(process.execPath, path.join(root, "bin", "uv"));
    const env = {
      ...INIT,
      [pathKey]: `${path.join(root, "bin")}${path.delimiter}${process.env[pathKey] ?? ""}`,
      NODE_OPTIONS: `--require "${path.join(root, "stub-uv.cjs").replace(/\\/g, "/")}"`,
    };
    const result = run(root, "verify-chain", [], env, { unset: UNSET });
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /^uv run pytest -q … \[SKIP\]/m);
    assert.match(result.stdout, /^ {2}\[SKIP\] pytest collected no tests — not verified$/m);
    assert.match(result.stdout, /^uv run python -m compileall .* … \[PASS\]/m);
    assert.match(result.stdout, /^harness environment smoke test … \[PASS\]/m);
  } finally {
    cleanup(root);
  }
});

// The framework repository's own layers, with a full suite, a matrix and a coverage gate (which
// runs the full suite again) that leave a marker.
function frameworkFixture() {
  const root = fixture();
  const layers = ["test", "e2e", "quality"];
  const scripts = { check: layers.map((layer) => `npm run ${layer}`).join(" && ") };
  for (const layer of layers) scripts[layer] = `node "${runner}" ${layer}`;
  write(root, "package.json", `${JSON.stringify({ name: "x", private: true, scripts }, null, 2)}\n`);
  write(root, "feature_list.json", `${JSON.stringify({ features: [] }, null, 2)}\n`);
  write(root, ".harness/manifest.json", `${JSON.stringify({ frameworkRepository: true }, null, 2)}\n`);
  write(root, ".harness/selftest/full.selftest.mjs", `import { test } from "node:test";\ntest("FULL SUITE RAN", () => {});\n`);
  write(root, ".harness/selftest/environment.smoke.mjs", `import { test } from "node:test";\ntest("SMOKE TEST RAN", () => {});\n`);
  write(root, "scripts/adoption-matrix.mjs", "console.log('STUB ADOPTION MATRIX RAN');\n");
  write(root, "coverage.mjs", "console.log('COVERAGE GATE RAN 90');\n");
  write(root, ".harness/quality.json", `${JSON.stringify({ enabled: true, gates: [{ name: "coverage", cmd: "node coverage.mjs", metric: { pattern: "RAN ([0-9]+)" }, min: 65 }] }, null, 2)}\n`);
  return root;
}

test("verify-chain: in the framework repository the full suite, the matrix and the coverage gate report SKIP and the smoke test runs; npm run check runs them all (feat-076)", () => {
  const root = frameworkFixture();
  try {
    const result = chain(root);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /\[SKIP\] Full harness self-tests — .*session start.*npm run test/);
    assert.match(result.stdout, /\[SKIP\] Adoption matrix — .*session start.*npm run e2e -- --full/);
    assert.match(result.stdout, /\[SKIP\] Quality gates — .*session start.*npm run quality/);
    assert.match(result.stdout, /^harness environment smoke test … \[PASS\]/m);
    const logs = readdirSync(path.join(root, ".harness/logs/init")).map((name) => readFileSync(path.join(root, ".harness/logs/init", name), "utf8")).join("");
    assert.match(logs, /SMOKE TEST RAN/);
    assert.doesNotMatch(logs, /FULL SUITE RAN|STUB ADOPTION MATRIX RAN|COVERAGE GATE RAN/);

    const env = { ...process.env };
    for (const name of [...UNSET, "CW_INIT_SH", "HARNESS_CHECK_FULL"]) delete env[name];
    const check = spawnSync("npm run check", { cwd: root, encoding: "utf8", shell: true, env });
    assert.equal(check.status, 0, `${check.stdout}${check.stderr}`);
    for (const marker of ["FULL SUITE RAN", "SMOKE TEST RAN", "STUB ADOPTION MATRIX RAN", "COVERAGE GATE RAN"]) assert.ok(check.stdout.includes(marker), marker);
  } finally {
    cleanup(root);
  }
});

test("verify-chain: an adopter runs the same steps as before: its own check, then the smoke test (feat-076)", () => {
  const root = chainFixture({ lint: "", check: `console.log("PASS: product check " + process.env.CW_INIT_SH);` });
  try {
    const result = chain(root);
    assert.equal(result.exit, 0, result.output);
    const steps = result.stdout.split(/\r?\n/).filter((line) => line.includes(" … ")).map((line) => line.split(" … ")[0]);
    assert.deepEqual(steps, ["npm run check", "harness environment smoke test"]);
    assert.match(readFileSync(path.join(root, ".harness/logs/init/01-npm-run-check.log"), "utf8"), /product check 1/);
  } finally {
    cleanup(root);
  }
});

// `bash` on Windows may resolve to WSL, which cannot see the fixture's paths, so Windows uses
// the one Git for Windows ships next to git.
function bash() {
  if (process.platform !== "win32") return "bash";
  const found = spawnSync("git", ["--exec-path"], { encoding: "utf8" }).stdout.trim();
  const candidate = path.resolve(found, "..", "..", "..", "bin", "bash.exe");
  return existsSync(candidate) ? candidate : null;
}

test("init.sh: a freshly created project completes with placeholder warnings and the brief; npm run check and check-arch still fail (feat-076)", (t) => {
  const shell = bash();
  if (!shell) {
    t.skip("no bash from Git for Windows");
    return;
  }
  const root = fixture();
  try {
    adopt(root, { skipExisting: true });
    // A shipped self-test runs from an adopter whose product files are absent here.
    normalizeFixtureScripts(root);
    generateHarnessDocs(root);
    const env = { ...process.env };
    for (const name of [...UNSET, "CW_INIT_SH", "HARNESS_CHECK_FULL"]) delete env[name];
    const git = (...args) => assert.equal(spawnSync("git", args, { cwd: root }).status, 0, args.join(" "));
    git("init", "-q", "-b", "main");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    git("config", "commit.gpgsign", "false");
    git("add", "-A");
    git("commit", "-q", "-m", "adopt");

    const init = spawnSync(shell, ["init.sh"], { cwd: root, encoding: "utf8", env });
    const output = `${init.stdout}${init.stderr}`;
    assert.equal(init.status, 0, output);
    assert.match(init.stdout, /\[SKIP\] Product tests.*package.json/);
    for (const doc of ["README.md", "docs/PRODUCT.md", "docs/quality-document.md"]) {
      const warnings = init.stdout.split(/\r?\n/).filter((line) => line.includes(`[WARN] ${doc} is unchanged from its template`));
      assert.equal(warnings.length, 2, `${doc}: one warning from lint, one from arch-003\n${output}`);
    }
    assert.match(init.stdout, /=== Session brief/);

    for (const command of ["npm run check", "npm run check-arch"]) {
      const result = spawnSync(command, { cwd: root, encoding: "utf8", shell: true, env });
      assert.notEqual(result.status, 0, `${command} must fail on unfilled docs`);
      assert.match(`${result.stdout}${result.stderr}`, /README\.md is unchanged|placeholder template text/);
    }
  } finally {
    cleanup(root);
  }
});

// ---- One reading list: the entry files point to AGENTS.md ----

const ENTRY_RULE = /CLAUDE\.md must import AGENTS\.md|must not list/;

test("lint: in the framework repository CLAUDE.md must import AGENTS.md and no entry file may name the state files (feat-076)", () => {
  const root = fixture();
  try {
    adopt(root, { skipExisting: true });
    const manifestPath = path.join(root, ".harness/manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const lint = () => run(root, "lint", [], INIT).output;
    // Written here, not read from the repository: an adopter may keep its own entry files.
    const original = "# CLAUDE.md\n\n@AGENTS.md\n";
    const broken = "# CLAUDE.md\n\nRead AGENTS.md.\n";
    for (const file of ["GEMINI.md", "codex.md"]) writeFileSync(path.join(root, file), `# ${file}\n\nRead AGENTS.md.\n`, "utf8");

    writeFileSync(path.join(root, "CLAUDE.md"), broken, "utf8");
    assert.doesNotMatch(lint(), ENTRY_RULE, "an adopter may keep its own CLAUDE.md");

    writeFileSync(manifestPath, `${JSON.stringify({ ...manifest, frameworkRepository: true }, null, 2)}\n`, "utf8");
    assert.match(lint(), /CLAUDE\.md must import AGENTS\.md with a line @AGENTS\.md/);
    writeFileSync(path.join(root, "CLAUDE.md"), original, "utf8");
    assert.doesNotMatch(lint(), ENTRY_RULE);

    for (const [file, name] of [["CLAUDE.md", "feature_list.json"], ["GEMINI.md", "PROGRESS.md"], ["codex.md", "feature_list.json"]]) {
      const text = readFileSync(path.join(root, file), "utf8");
      writeFileSync(path.join(root, file), `${text}\nRead ${name}.\n`, "utf8");
      assert.match(lint(), new RegExp(`${file.replace(".", "\\.")} must not list ${name.replace(".", "\\.")}`));
      writeFileSync(path.join(root, file), text, "utf8");
    }
  } finally {
    cleanup(root);
  }
});

// An adopter may add that script, and owns many of these files, so only the repository they
// ship from checks them.
test("no shipped file names an npm script for the brief, which does not exist (feat-076)", (t) => {
  const missing = ["npm run", "brief"].join(" ");
  const manifest = JSON.parse(readFileSync(path.join(HARNESS_ROOT, ".harness/manifest.json"), "utf8"));
  if (manifest.frameworkRepository !== true) {
    t.skip("only the framework repository ships these files");
    return;
  }
  assert.equal(JSON.parse(readFileSync(path.join(HARNESS_ROOT, "package.json"), "utf8")).scripts.brief, undefined);
  const hits = [];
  const visit = (rel) => {
    const full = path.join(HARNESS_ROOT, rel);
    if (!existsSync(full)) return;
    let entries = null;
    try {
      entries = readdirSync(full);
    } catch {
      if (readFileSync(full, "utf8").includes(missing)) hits.push(rel);
      return;
    }
    for (const name of entries) visit(`${rel}/${name}`);
  };
  for (const rel of ["AGENTS.md", "CLAUDE.md", "GEMINI.md", "codex.md", "Makefile", "package.json", "init.sh", "scripts", "skills", "templates", ".harness/selftest", "README.md", "docs"]) visit(rel);
  assert.deepEqual(hits, []);
});
