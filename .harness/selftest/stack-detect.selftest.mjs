import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  PY_COMPILE_EXCLUDE,
  detectRuntime,
  detectPackageManager,
  getInstallCommand,
  getVerifyChain,
  productTest,
  resolveLayer,
  resolveQualityPreset,
} from "../../scripts/stack-detect.mjs";

function fixture(files) {
  const root = mkdtempSync(path.join(os.tmpdir(), "cw-unit-"));
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content, "utf8");
  }
  return root;
}

function addPythonStub(root) {
  const executable = process.platform === "win32"
    ? path.join(root, ".venv", "Scripts", "python.exe")
    : path.join(root, ".venv", "bin", "python");
  mkdirSync(path.dirname(executable), { recursive: true });
  writeFileSync(executable, process.platform === "win32" ? "@exit /b 0\n" : "#!/bin/sh\nexit 0\n", "utf8");
  if (process.platform !== "win32") chmodSync(executable, 0o755);
}

test("detectRuntime: product stacks take precedence over the harness package.json", () => {
  const root = fixture({
    "package.json": "{}",
    "pyproject.toml": "[project]\nname = \"x\"\n",
  });
  assert.equal(detectRuntime(root), "python");
  rmSync(root, { recursive: true, force: true });
});

test("detectRuntime: each manifest marker resolves to its stack", () => {
  const cases = [
    [["go.mod"], "go"],
    [["Cargo.toml"], "rust"],
    [["pom.xml"], "jvm"],
    [["app.csproj"], "dotnet"],
    [["package.json"], "node"],
    [["requirements.txt"], "python"],
  ];
  for (const [files, expected] of cases) {
    const entries = {};
    for (const file of files) entries[file] = "";
    const root = fixture(entries);
    assert.equal(detectRuntime(root), expected, `${files[0]} should resolve to ${expected}`);
    rmSync(root, { recursive: true, force: true });
  }
  const empty = fixture({});
  assert.equal(detectRuntime(empty), "none");
  rmSync(empty, { recursive: true, force: true });
});

// #97: a Node product's requirements.txt (docs, helper scripts) must not turn it into a
// Python project whose layers never run the product's own scripts. The harness's own
// package.json declares no dependencies, so a Python adopter still resolves to python.
test("detectRuntime: requirements.txt next to a package.json with dependencies is node (#97)", () => {
  const nodeProduct = fixture({
    "package.json": JSON.stringify({ dependencies: { express: "^4.0.0" }, scripts: { test: "node --test" } }),
    "requirements.txt": "mkdocs\n",
  });
  assert.equal(detectRuntime(nodeProduct), "node");
  rmSync(nodeProduct, { recursive: true, force: true });

  const pythonAdopter = fixture({ "package.json": JSON.stringify({ scripts: { test: "node x" } }), "requirements.txt": "flask\n" });
  assert.equal(detectRuntime(pythonAdopter), "python");
  rmSync(pythonAdopter, { recursive: true, force: true });
});

// #132: each of these layouts fell through to node, because the harness's own package.json is
// always present, and the node test layer never ran the product's tests.
test("detectRuntime: setup.py, Pipfile, .fsproj/.vbproj/.slnx and settings.gradle layouts (#132)", () => {
  const cases = [
    ["setup.py", "python"],
    ["Pipfile", "python"],
    ["app.fsproj", "dotnet"],
    ["app.vbproj", "dotnet"],
    ["app.slnx", "dotnet"],
    ["settings.gradle", "jvm"],
    ["settings.gradle.kts", "jvm"],
  ];
  for (const [file, expected] of cases) {
    const root = fixture({ "package.json": "{}", [file]: "" });
    assert.equal(detectRuntime(root), expected, `${file} should resolve to ${expected}`);
    rmSync(root, { recursive: true, force: true });
  }

  const gradle = fixture({ "settings.gradle.kts": "", gradlew: "", "gradlew.bat": "" });
  assert.equal(resolveLayer("jvm", "test", gradle).cmd, process.platform === "win32" ? ".\\gradlew.bat test" : "sh ./gradlew test");
  rmSync(gradle, { recursive: true, force: true });

  const setupPy = fixture({ "package.json": "{}", "setup.py": "" });
  assert.equal(getInstallCommand(setupPy), "pip install -e .");
  rmSync(setupPy, { recursive: true, force: true });
});

// #132: the dev layer read compose files from the process's directory, not cwd, missed the
// canonical compose.yaml/compose.yml names, and ran the removed v1 docker-compose CLI.
test("resolveLayer: dev runs docker compose up for every compose file name in cwd (#132)", () => {
  for (const file of ["compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml"]) {
    const root = fixture({ [file]: "" });
    assert.deepEqual(resolveLayer("go", "dev", root), { cmd: "docker compose up", skip: "" }, file);
    rmSync(root, { recursive: true, force: true });
  }
  const none = fixture({});
  assert.equal(resolveLayer("go", "dev", none).cmd, "");
  rmSync(none, { recursive: true, force: true });
});

// #132: the node verify chain read package.json and the lockfile from the process's directory.
test("getVerifyChain: node reads scripts and the package manager from cwd (#132)", () => {
  const root = fixture({ "package.json": JSON.stringify({ scripts: { test: "node --test" } }), "pnpm-lock.yaml": "" });
  assert.deepEqual(getVerifyChain(root), [{ cmd: "pnpm run test", allowedExitCodes: [0] }]);
  rmSync(root, { recursive: true, force: true });
});

// #133: `check` runs the whole chain, so init.sh must not run lint, test and build again after it.
test("getVerifyChain: node runs only check when it exists, else typecheck, lint, test, build (#133)", () => {
  const step = (name) => ({ cmd: `npm run ${name}`, allowedExitCodes: [0] });
  const layers = { typecheck: "x", lint: "x", test: "x", build: "x" };
  const withCheck = fixture({ "package.json": JSON.stringify({ scripts: { check: "x", ...layers } }) });
  assert.deepEqual(getVerifyChain(withCheck), [step("check")]);
  rmSync(withCheck, { recursive: true, force: true });

  const withoutCheck = fixture({ "package.json": JSON.stringify({ scripts: layers }) });
  assert.deepEqual(getVerifyChain(withoutCheck), ["typecheck", "lint", "test", "build"].map(step));
  rmSync(withoutCheck, { recursive: true, force: true });
});

test("detectPackageManager: lockfiles win, npm is the default", () => {
  const npmRoot = fixture({ "package.json": "{}" });
  assert.equal(detectPackageManager(npmRoot), "npm");
  rmSync(npmRoot, { recursive: true, force: true });

  const pnpmRoot = fixture({ "package.json": "{}", "pnpm-lock.yaml": "" });
  assert.equal(detectPackageManager(pnpmRoot), "pnpm");
  rmSync(pnpmRoot, { recursive: true, force: true });

  const empty = fixture({});
  assert.equal(detectPackageManager(empty), "");
  rmSync(empty, { recursive: true, force: true });
});

test("getInstallCommand: skips empty node projects and uses lock-preserving installs", () => {
  const empty = fixture({ "package.json": JSON.stringify({}) });
  assert.equal(getInstallCommand(empty), "");
  rmSync(empty, { recursive: true, force: true });

  const invalid = fixture({ "package.json": "{invalid" });
  assert.equal(getInstallCommand(invalid), "npm install");
  rmSync(invalid, { recursive: true, force: true });

  const locked = fixture({
    "package.json": JSON.stringify({ dependencies: { example: "^1.0.0" } }),
    "package-lock.json": "{}",
  });
  assert.equal(getInstallCommand(locked), "npm ci");
  rmSync(locked, { recursive: true, force: true });

  const unlocked = fixture({ "package.json": JSON.stringify({ devDependencies: { example: "^1.0.0" } }) });
  assert.equal(getInstallCommand(unlocked), "npm install");
  rmSync(unlocked, { recursive: true, force: true });
});

// Layer commands for uv projects are covered by "python lockfiles select uv and poetry runners".
test("uv projects install with uv sync and init.sh verifies inside the project environment", () => {
  const locked = fixture({
    "pyproject.toml": "[project]\nname = \"x\"\n",
    "uv.lock": "",
  });
  assert.equal(getInstallCommand(locked), "uv sync --locked");
  assert.deepEqual(getVerifyChain(locked), [
    { cmd: "uv", args: ["run", "pytest", "-q"], allowedExitCodes: [0], skipExitCodes: { 5: "pytest collected no tests" } },
    {
      cmd: "uv",
      args: ["run", "python", "-m", "compileall", "-q", "-x", PY_COMPILE_EXCLUDE, "."],
      allowedExitCodes: [0],
    },
  ]);
  rmSync(locked, { recursive: true, force: true });

  const configured = fixture({ "pyproject.toml": "[project]\nname = \"x\"\n\n[tool.uv]\n" });
  assert.equal(getInstallCommand(configured), "uv sync");
  rmSync(configured, { recursive: true, force: true });

  const standard = fixture({ "pyproject.toml": "[project]\nname = \"x\"\n" });
  assert.equal(getInstallCommand(standard), "pip install -e .");
  rmSync(standard, { recursive: true, force: true });
});

// #98: pip refuses ".[dev]" for a project with no setup.py or [project] table, and Poetry dev
// groups are not a [dev] extra, so each layout gets the install command that works for it.
test("getInstallCommand: python install matches the project layout (#98)", () => {
  const cases = [
    [{ "pyproject.toml": "[project]\nname = \"x\"\n\n[project.optional-dependencies]\ndev = [\"pytest\"]\n" }, 'pip install -e ".[dev]"'],
    [{ "pyproject.toml": "[project]\nname = \"x\"\noptional-dependencies = { dev = [\"pytest\"] }\n" }, 'pip install -e ".[dev]"'],
    [{ "pyproject.toml": "[project]\nname = \"x\"\n\n[project.optional-dependencies]\ndocs = [\"mkdocs\"]\n" }, "pip install -e ."],
    [{ "requirements.txt": "flask\n" }, "pip install -r requirements.txt"],
    [{ "requirements.txt": "flask\n", "requirements-dev.txt": "pytest\n" }, "pip install -r requirements.txt -r requirements-dev.txt"],
    [{ "requirements.txt": "flask\n", "setup.py": "" }, "pip install -e ."],
    [{ "pyproject.toml": "[tool.ruff]\nline-length = 100\n", "requirements.txt": "flask\n" }, "pip install -r requirements.txt"],
    [{ "pyproject.toml": "[tool.poetry]\nname = \"x\"\n", "poetry.lock": "" }, "poetry install"],
  ];
  for (const [files, expected] of cases) {
    const root = fixture(files);
    assert.equal(getInstallCommand(root), expected, Object.keys(files).join(", "));
    rmSync(root, { recursive: true, force: true });
  }
});

test("PY_COMPILE_EXCLUDE matches both path separators", () => {
  const re = new RegExp(PY_COMPILE_EXCLUDE);
  assert.ok(re.test("/project/node_modules/pkg.py"), "POSIX separator");
  assert.ok(re.test("C:\\project\\node_modules\\pkg.py"), "Windows separator");
  assert.ok(re.test("C:\\project\\.venv\\lib\\x.py"), "Windows .venv");
  assert.ok(!re.test("/project/src/main.py"), "product code is not excluded");
});

test("productTest: only a product command counts after the harness check (feat-079)", () => {
  const root = fixture({});
  const wrapper = "node scripts/framework-check.mjs test";
  try {
    for (const [script, expected] of [
      [wrapper, ""],
      [wrapper + " && " + wrapper, ""],
      ['node "./scripts/framework-check.mjs" test', ""],
      [wrapper + " && vitest run", "vitest run"],
      ["node --test", "node --test"],
    ]) {
      writeFileSync(path.join(root, "package.json"), "\uFEFF" + JSON.stringify({ scripts: { test: script } }));
      assert.equal(productTest(root).cmd, expected, script);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("resolveLayer: node layers come from package.json scripts, missing ones SKIP", () => {
  const root = fixture({
    "package.json": JSON.stringify({ scripts: { lint: "eslint .", typecheck: "tsc --noEmit" } }),
  });
  assert.equal(resolveLayer("node", "lint", root).cmd, "eslint .");
  assert.equal(resolveLayer("node", "typecheck", root).cmd, "tsc --noEmit");
  assert.equal(resolveLayer("node", "test", root).cmd, "");
  assert.match(resolveLayer("node", "test", root).skip, /no test script/);
  rmSync(root, { recursive: true, force: true });
});

test("resolveLayer: python test resolves or SKIPs honestly", () => {
  const root = fixture({ "pyproject.toml": "[project]\nname = \"x\"\n" });
  const resolved = resolveLayer("python", "test", root);
  if (resolved.cmd) {
    assert.match(resolved.cmd, /-m pytest/);
  } else {
    assert.match(resolved.skip, /pytest is not installed|python interpreter not found/);
  }
  const lint = resolveLayer("python", "lint", root);
  if (lint.cmd) {
    assert.match(lint.cmd, /ruff check \.$/);
  } else {
    assert.match(lint.skip, /ruff is not installed|uv is not installed|poetry is not installed/);
  }
  rmSync(root, { recursive: true, force: true });
});

test("resolveLayer: python lockfiles select uv and poetry runners", () => {
  const bin = mkdtempSync(path.join(os.tmpdir(), "cw-python-runners-"));
  const originalPath = process.env.PATH;
  for (const name of ["uv", "poetry"]) {
    const executable = path.join(bin, process.platform === "win32" ? `${name}.cmd` : name);
    writeFileSync(executable, process.platform === "win32" ? "@exit /b 0\n" : "#!/bin/sh\nexit 0\n", "utf8");
    if (process.platform !== "win32") chmodSync(executable, 0o755);
  }
  process.env.PATH = `${bin}${path.delimiter}${originalPath ?? ""}`;
  try {
    for (const [lockfile, runner] of [["uv.lock", "uv run"], ["poetry.lock", "poetry run"]]) {
      const root = fixture({ "pyproject.toml": "[project]\nname = \"x\"\n", [lockfile]: "" });
      assert.equal(resolveLayer("python", "lint", root).cmd, `${runner} ruff check .`);
      assert.equal(resolveLayer("python", "typecheck", root).cmd, `${runner} mypy src/`);
      assert.equal(resolveLayer("python", "test", root).cmd, `${runner} python -m pytest -q`);
      rmSync(root, { recursive: true, force: true });
    }
  } finally {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    rmSync(bin, { recursive: true, force: true });
  }
});

// #114: the layers run through a shell, which is cmd.exe on Windows, and cmd.exe cannot run
// ./gradlew. POSIX runs the wrapper through sh, so a missing exec bit does not matter either.
test("jvm: the Gradle wrapper runs as gradlew.bat on Windows and through sh elsewhere (#114)", () => {
  const windows = process.platform === "win32";
  const expected = windows ? ".\\gradlew.bat test" : "sh ./gradlew test";
  const root = fixture({ "build.gradle": "", gradlew: "", "gradlew.bat": "" });
  assert.deepEqual(resolveLayer("jvm", "test", root), { cmd: expected, skip: "" });
  assert.deepEqual(getVerifyChain(root), [{ cmd: expected, allowedExitCodes: [0] }]);
  rmSync(root, { recursive: true, force: true });

  const other = fixture({ "build.gradle.kts": "", [windows ? "gradlew" : "gradlew.bat"]: "" });
  assert.equal(resolveLayer("jvm", "test", other).cmd, "");
  assert.match(resolveLayer("jvm", "test", other).skip, windows ? /gradlew\.bat\) is not present/ : /gradlew\) is not present/);
  rmSync(other, { recursive: true, force: true });

  const maven = fixture({ "pom.xml": "" });
  assert.deepEqual(getVerifyChain(maven), [{ cmd: "mvn test", allowedExitCodes: [0] }]);
  rmSync(maven, { recursive: true, force: true });
});

// #113: the coverage preset must probe and run pytest-cov in the same environment as the
// test layer, or a uv/Poetry/venv project SKIPs coverage (or runs it outside its environment).
test("resolveQualityPreset: python coverage uses the uv, poetry and .venv runners (#113)", () => {
  const bin = mkdtempSync(path.join(os.tmpdir(), "cw-python-runners-"));
  const originalPath = process.env.PATH;
  for (const name of ["uv", "poetry"]) {
    const executable = path.join(bin, process.platform === "win32" ? `${name}.cmd` : name);
    writeFileSync(executable, process.platform === "win32" ? "@exit /b 0\n" : "#!/bin/sh\nexit 0\n", "utf8");
    if (process.platform !== "win32") chmodSync(executable, 0o755);
  }
  process.env.PATH = `${bin}${path.delimiter}${originalPath ?? ""}`;
  const args = "-m pytest -q --cov=src --cov-report=term --cov-report=json:.harness/quality/coverage.json";
  try {
    for (const [lockfile, runner] of [["uv.lock", "uv run"], ["poetry.lock", "poetry run"]]) {
      const root = fixture({ "pyproject.toml": "[project]\nname = \"x\"\n", "src/app.py": "", [lockfile]: "" });
      const preset = resolveQualityPreset("python", "coverage", root);
      assert.equal(preset.skip, "", lockfile);
      assert.equal(preset.cmd, `${runner} python ${args}`);
      rmSync(root, { recursive: true, force: true });
    }
  } finally {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    rmSync(bin, { recursive: true, force: true });
  }

  if (process.platform !== "win32") {
    const root = fixture({ "pyproject.toml": "[project]\nname = \"x\"\n", "src/app.py": "" });
    addPythonStub(root);
    assert.equal(resolveQualityPreset("python", "coverage", root).cmd, `"./.venv/bin/python" ${args}`);
    rmSync(root, { recursive: true, force: true });
  }
});

test("resolveLayer: python .venv uses its interpreter and configured mypy files", { skip: process.platform === "win32" }, () => {
  const root = fixture({
    "pyproject.toml": "[project]\nname = \"x\"\n[tool.mypy]\nfiles = [\"apps\", \"packages\"]\n",
  });
  addPythonStub(root);
  const python = '"./.venv/bin/python"';
  assert.equal(resolveLayer("python", "lint", root).cmd, `${python} -m ruff check .`);
  assert.equal(resolveLayer("python", "typecheck", root).cmd, `${python} -m mypy`);
  assert.equal(resolveLayer("python", "test", root).cmd, `${python} -m pytest -q`);
  rmSync(root, { recursive: true, force: true });
});

test("resolveLayer: mypy uses configured files from supported configs and defaults to src/", { skip: process.platform === "win32" }, () => {
  for (const [config, content] of [
    ["pyproject.toml", "[project]\nname = \"x\"\n[tool.mypy]\nfiles = [\"apps\", \"packages\"]\n"],
    ["mypy.ini", "[mypy]\nfiles = apps, packages\n"],
    [".mypy.ini", "[mypy]\nfiles = apps, packages\n"],
    ["setup.cfg", "[mypy]\nfiles = apps, packages\n"],
  ]) {
    const root = fixture({ "pyproject.toml": "[project]\nname = \"x\"\n", [config]: content });
    addPythonStub(root);
    assert.equal(resolveLayer("python", "typecheck", root).cmd, '"./.venv/bin/python" -m mypy');
    rmSync(root, { recursive: true, force: true });
  }

  const root = fixture({ "pyproject.toml": "[project]\nname = \"x\"\n" });
  addPythonStub(root);
  assert.equal(resolveLayer("python", "typecheck", root).cmd, '"./.venv/bin/python" -m mypy src/');
  rmSync(root, { recursive: true, force: true });
});
