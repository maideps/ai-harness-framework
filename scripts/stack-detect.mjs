#!/usr/bin/env node

// Stack detection — the single source of truth for "what kind of project is this
// and how do we verify it". Consumed by:
//   - scripts/framework-check.mjs (run-layer, verify-chain, setup modes)
//   - init.sh                    (install + verification bootstrap)
//   - the Makefile               (via framework-check.mjs run-layer)
// Detection rules are documented in docs/ARCHITECTURE.md (Runner Consolidation).

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { execSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const LAYERS = ["lint", "typecheck", "test", "build", "e2e", "dev"];

// Product stacks take precedence over the harness runtime: an adopter repo
// always contains the harness's own package.json (CORE), so node must be the
// LAST fallback — otherwise a python/go/rust product would be shadowed and
// its layers would never resolve (D-010).
export function detectRuntime(cwd = ".") {
  const at = (rel) => existsSync(path.join(cwd, rel));
  if (at("pyproject.toml") || at("setup.py") || at("Pipfile")) return "python";
  // A requirements.txt alone is a weak signal: Node products often carry one for docs or
  // helper scripts. A package.json that declares dependencies is the product (#97); the
  // harness's own package.json declares none, so a Python adopter still resolves to python.
  if (at("requirements.txt") && !(at("package.json") && hasNodeDependencies(cwd))) return "python";
  if (at("go.mod")) return "go";
  if (at("Cargo.toml")) return "rust";
  if (at("pom.xml") || hasGradleBuild(cwd)) return "jvm";
  try {
    const dotnet = readdirSync(cwd).filter((name) => /\.(csproj|fsproj|vbproj|sln|slnx)$/.test(name));
    if (dotnet.length > 0) return "dotnet";
  } catch {
    // unreadable directory — treat as unknown
  }
  if (at("package.json")) return "node";
  return "none";
}

// A multi-project Gradle build may keep only settings.gradle(.kts) at the root.
export function hasGradleBuild(cwd = ".") {
  return ["build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts"]
    .some((file) => existsSync(path.join(cwd, file)));
}

export function detectPackageManager(cwd = ".") {
  const at = (rel) => existsSync(path.join(cwd, rel));
  if (!at("package.json")) return "";
  if (at("pnpm-lock.yaml")) return "pnpm";
  if (at("yarn.lock")) return "yarn";
  if (at("bun.lock") || at("bun.lockb")) return "bun";
  return "npm";
}

export function isUvProject(cwd = ".") {
  if (existsSync(path.join(cwd, "uv.lock"))) return true;
  try {
    const pyproject = readFileSync(path.join(cwd, "pyproject.toml"), "utf8");
    return /^\s*\[tool\.uv(?:\.[^\]]+)?\]\s*(?:#.*)?$/m.test(pyproject);
  } catch {
    return false;
  }
}

function hasNodeDependencies(cwd = ".") {
  try {
    const manifest = JSON.parse(readFileSync(path.join(cwd, "package.json"), "utf8"));
    return ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]
      .some((key) => Object.keys(manifest[key] ?? {}).length > 0);
  } catch {
    return true;
  }
}

// Whether pyproject.toml declares a "dev" optional-dependency group (pip's [dev] extra),
// as a [project.optional-dependencies] table key or an inline optional-dependencies table.
function hasDevExtra(pyproject) {
  if (/^\s*optional-dependencies\s*=\s*\{[^}]*\bdev\s*=/m.test(pyproject)) return true;
  let inSection = false;
  for (const line of pyproject.split(/\r?\n/)) {
    const section = line.match(/^\s*\[([^\]]+)\]/);
    if (section) inSection = section[1].trim() === "project.optional-dependencies";
    else if (inSection && /^\s*"?dev"?\s*=/.test(line)) return true;
  }
  return false;
}

function toolAvailable(probe, cwd = ".") {
  try {
    // The probe is the complete command — callers pass the full version probe
    // (e.g. "go version", "cargo --version"). Appending --version here broke
    // tools whose probe already carried the flag ("go version --version").
    execSync(probe, { stdio: "pipe", shell: true, cwd });
    return true;
  } catch {
    return false;
  }
}

function pythonInterpreter(cwd = ".") {
  for (const candidate of ["python3", "python", "py -3"]) {
    if (toolAvailable(`${candidate} --version`, cwd)) return candidate;
  }
  return "";
}

function pythonRunner(cwd = ".") {
  const at = (rel) => existsSync(path.join(cwd, rel));
  if (at("uv.lock")) {
    return { kind: "uv", prefix: "uv run", python: "uv run python" };
  }
  if (at("poetry.lock")) {
    return { kind: "poetry", prefix: "poetry run", python: "poetry run python" };
  }

  const interpreter = process.platform === "win32"
    ? path.join(".venv", "Scripts", "python.exe")
    : path.join(".venv", "bin", "python");
  if (at(interpreter)) {
    const executable = `".${path.sep}${interpreter}"`;
    return { kind: "venv", prefix: executable, python: executable };
  }

  return { kind: "global", prefix: "", python: pythonInterpreter(cwd) };
}

function pythonRunnerAvailable(runner, cwd) {
  if (runner.kind === "uv") return toolAvailable("uv --version", cwd);
  if (runner.kind === "poetry") return toolAvailable("poetry --version", cwd);
  if (runner.kind === "venv") return toolAvailable(`${runner.prefix} --version`, cwd);
  return true;
}

function pythonToolCommand(runner, tool) {
  return runner.kind === "venv"
    ? `${runner.prefix} -m ${tool}`
    : `${runner.prefix}${runner.prefix ? " " : ""}${tool}`;
}

function pythonToolProbe(runner, tool) {
  const prefix = runner.kind === "uv" ? "uv run --no-sync" : runner.prefix;
  const command = runner.kind === "venv"
    ? `${prefix} -m ${tool}`
    : `${prefix}${prefix ? " " : ""}${tool}`;
  return `${command} --version`;
}

function hasMypyFiles(cwd) {
  const configs = [
    ["pyproject.toml", "tool.mypy"],
    ["mypy.ini", "mypy"],
    [".mypy.ini", "mypy"],
    ["setup.cfg", "mypy"],
  ];
  for (const [file, sectionName] of configs) {
    try {
      const lines = readFileSync(path.join(cwd, file), "utf8").split(/\r?\n/);
      let inSection = false;
      for (const line of lines) {
        const section = line.match(/^\s*\[([^\]]+)\]/);
        if (section) {
          inSection = section[1].toLowerCase() === sectionName;
        } else if (inSection && /^\s*files\s*(?:=|:)/i.test(line) && !/^\s*[#;]/.test(line)) {
          return true;
        }
      }
    } catch {
      // Missing or unreadable config — try the next supported file.
    }
  }
  return false;
}

// Layer and verify commands run through a shell, which is cmd.exe on Windows, and cmd.exe
// cannot run ./gradlew. The explicit .\ path still works when NoDefaultCurrentDirectoryInExePath
// stops cmd.exe searching the current directory. On POSIX, sh runs the wrapper even without
// its exec bit (#114).
const GRADLE_WRAPPER = process.platform === "win32" ? "gradlew.bat" : "gradlew";
const GRADLE_TEST = process.platform === "win32" ? ".\\gradlew.bat test" : "sh ./gradlew test";

function readNodeScripts(cwd = ".") {
  try {
    return JSON.parse(readFileSync(path.join(cwd, "package.json"), "utf8").replace(/^\uFEFF/, "")).scripts ?? {};
  } catch {
    return {};
  }
}

// npm runs the entire script, including any product tool chained after the graph check.
// Identify that tool for evidence without running it a second time. Only the unmodified
// harness entrypoint delegates to a detected non-Node stack.
export function productTest(cwd = ".", layer = "test") {
  const script = resolveLayer("node", layer, cwd).cmd;
  const wrapper = (step) => /^node\s+(?:"[^"]*framework-check\.mjs"|\S*framework-check\.mjs)\s+(test|e2e)$/.exec(step)?.[1] === layer;
  const steps = script.split(/\s*&&\s*/);
  if (!wrapper(steps[0])) return { cmd: script, chained: false };
  if (!steps.every(wrapper)) return { cmd: script.slice(script.indexOf("&&") + 2).trim(), chained: true };
  if (layer === "e2e") return { cmd: "", chained: false };
  const runtime = detectRuntime(cwd);
  if (runtime !== "node" && runtime !== "none") return { ...resolveLayer(runtime, "test", cwd), runtime };
  return { cmd: "", skip: 'configure package.json "test" with "node scripts/framework-check.mjs test && node --test" or your test command' };
}

// Resolve the direct command for one verification layer in the detected stack.
// Returns { cmd, skip }: cmd is the exact command to execute (for node stacks
// this is the package.json script value, executed directly by run-layer with
// node_modules/.bin on PATH); skip is the human-readable SKIP reason when the
// layer is not configured.
export function resolveLayer(runtime, layer, cwd = ".") {
  if (layer === "dev") return resolveDev(runtime, cwd);
  switch (runtime) {
    case "node": {
      const scripts = readNodeScripts(cwd);
      let value = scripts[layer];
      if (layer === "typecheck" && typeof value !== "string" && typeof scripts["type-check"] === "string") {
        value = scripts["type-check"];
      }
      if (typeof value !== "string" || !value.trim()) {
        return { cmd: "", skip: `package.json has no ${layer === "typecheck" ? "typecheck" : layer} script` };
      }
      return { cmd: value.trim(), skip: "" };
    }
    case "python": {
      const runner = pythonRunner(cwd);
      switch (layer) {
        case "lint": {
          if (!pythonRunnerAvailable(runner, cwd)) return { cmd: "", skip: `${runner.kind} is not installed` };
          const command = pythonToolCommand(runner, "ruff");
          return toolAvailable(pythonToolProbe(runner, "ruff"), cwd)
            ? { cmd: `${command} check .`, skip: "" }
            : { cmd: "", skip: "ruff is not installed" };
        }
        case "typecheck": {
          if (!pythonRunnerAvailable(runner, cwd)) return { cmd: "", skip: `${runner.kind} is not installed` };
          const command = pythonToolCommand(runner, "mypy");
          if (!toolAvailable(pythonToolProbe(runner, "mypy"), cwd)) {
            return { cmd: "", skip: "mypy is not installed" };
          }
          return { cmd: hasMypyFiles(cwd) ? command : `${command} src/`, skip: "" };
        }
        case "test": {
          if (runner.kind === "global" && !runner.python) {
            return { cmd: "", skip: "python interpreter not found" };
          }
          if (!pythonRunnerAvailable(runner, cwd)) return { cmd: "", skip: `${runner.kind} is not installed` };
          const python = runner.kind === "uv" ? "uv run --no-sync python" : runner.python;
          const probe = `${python} -m pytest --version`;
          if (!toolAvailable(probe, cwd)) return { cmd: "", skip: "pytest is not installed" };
          return { cmd: `${runner.python} -m pytest -q`, skip: "" };
        }
        case "build":
          return { cmd: "", skip: "no python build step configured" };
        case "e2e":
          return { cmd: "", skip: "no e2e tests configured" };
        default:
          return { cmd: "", skip: `no ${layer} step configured` };
      }
    }
    case "go": {
      const available = toolAvailable("go version", cwd);
      const missing = { cmd: "", skip: "go toolchain is not installed" };
      switch (layer) {
        case "lint": return available ? { cmd: "go vet ./...", skip: "" } : missing;
        case "typecheck": return { cmd: "", skip: "go has no separate type checking step" };
        case "test": return available ? { cmd: "go test ./...", skip: "" } : missing;
        case "build": return available ? { cmd: "go build ./...", skip: "" } : missing;
        case "e2e": return { cmd: "", skip: "no e2e tests configured" };
        default: return { cmd: "", skip: `no ${layer} step configured` };
      }
    }
    case "rust": {
      const available = toolAvailable("cargo --version", cwd);
      const missing = { cmd: "", skip: "rust toolchain is not installed" };
      switch (layer) {
        case "lint": return { cmd: "", skip: "no rust lint step configured" };
        case "typecheck": return { cmd: "", skip: "no rust typecheck step configured" };
        case "test": return available ? { cmd: "cargo test", skip: "" } : missing;
        case "build": return available ? { cmd: "cargo build", skip: "" } : missing;
        case "e2e": return { cmd: "", skip: "no e2e tests configured" };
        default: return { cmd: "", skip: `no ${layer} step configured` };
      }
    }
    case "jvm": {
      const maven = existsSync(path.join(cwd, "pom.xml"));
      const gradle = hasGradleBuild(cwd);
      if (layer === "test") {
        if (maven) return toolAvailable("mvn --version", cwd) ? { cmd: "mvn test", skip: "" } : { cmd: "", skip: "maven is not installed" };
        if (gradle) return existsSync(path.join(cwd, GRADLE_WRAPPER)) ? { cmd: GRADLE_TEST, skip: "" } : { cmd: "", skip: `gradle wrapper (${GRADLE_WRAPPER}) is not present` };
        return { cmd: "", skip: "no jvm build tool detected" };
      }
      return { cmd: "", skip: `no ${layer} step configured` };
    }
    case "dotnet":
      if (layer === "test") return toolAvailable("dotnet --version", cwd) ? { cmd: "dotnet test", skip: "" } : { cmd: "", skip: "dotnet is not installed" };
      return { cmd: "", skip: `no ${layer} step configured` };
    default:
      return { cmd: "", skip: "no runtime detected" };
  }
}

// Where quality-gate presets write their reports. The folder ignores itself
// (created by scripts/quality-gates.mjs), so adopters need no .gitignore change.
export const QUALITY_REPORT_DIR = ".harness/quality";

// Preset command and metric for one quality gate in the detected stack (feat-023).
// Returns { cmd, metric, skip } like resolveLayer: metric says where the number
// is read from — { pattern } (last regex match in the output) or { file, path }
// (a field of a JSON report). Only coverage has presets: mutation tools differ
// too much per stack, so a mutation gate always declares its own cmd and metric.
export function resolveQualityPreset(runtime, gate, cwd = ".") {
  const none = (reason) => ({ cmd: "", metric: null, skip: reason });
  const custom = `set "cmd" and "metric" on the gate in .harness/quality.json`;
  if (gate !== "coverage") return none(`no ${gate} preset — ${custom}`);
  const report = `${QUALITY_REPORT_DIR}/coverage`;
  switch (runtime) {
    case "node": {
      // Use the product's own script.
      const script = readNodeScripts(cwd).coverage;
      if (typeof script !== "string" || !script.trim()) {
        return none('package.json has no coverage script (for example "c8 --reporter=text node --test" or "vitest run --coverage")');
      }
      // c8, nyc, vitest, jest and node --experimental-test-coverage all print an "All files | <n> |" row.
      return { cmd: script.trim(), metric: { pattern: "all files\\s*\\|\\s*([\\d.]+)" }, skip: "" };
    }
    case "python": {
      // Probe and run pytest-cov in the project's environment, like the test layer (#113).
      const runner = pythonRunner(cwd);
      if (runner.kind === "global" && !runner.python) return none("python interpreter not found");
      if (!pythonRunnerAvailable(runner, cwd)) return none(`${runner.kind} is not installed`);
      const python = runner.kind === "uv" ? "uv run --no-sync python" : runner.python;
      if (!toolAvailable(`${python} -c "import pytest_cov"`, cwd)) return none("pytest-cov is not installed");
      const source = existsSync(path.join(cwd, "src")) ? "src" : ".";
      return {
        cmd: `${runner.python} -m pytest -q --cov=${source} --cov-report=term --cov-report=json:${report}.json`,
        metric: { file: `${report}.json`, path: "totals.percent_covered" },
        skip: "",
      };
    }
    case "go":
      if (!toolAvailable("go version", cwd)) return none("go toolchain is not installed");
      return {
        cmd: `go test -coverprofile=${report}.out ./... && go tool cover -func=${report}.out`,
        metric: { pattern: "total:\\s+\\(statements\\)\\s+([\\d.]+)%" },
        skip: "",
      };
    case "rust":
      if (!toolAvailable("cargo llvm-cov --version", cwd)) return none("cargo-llvm-cov is not installed");
      return {
        cmd: `cargo llvm-cov --json --summary-only --output-path ${report}.json`,
        metric: { file: `${report}.json`, path: "data.0.totals.lines.percent" },
        skip: "",
      };
    default:
      return none(`no coverage preset for ${runtime} — ${custom}`);
  }
}

function resolveDev(runtime, cwd = ".") {
  if (runtime === "node") {
    const scripts = readNodeScripts(cwd);
    if (typeof scripts.dev === "string" && scripts.dev.trim()) {
      return { cmd: scripts.dev.trim(), skip: "" };
    }
    return { cmd: "", skip: "no dev script in package.json" };
  }
  // compose.yaml is Compose's canonical name; docker-compose (v1) is no longer shipped.
  if (["compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml"].some((file) => existsSync(path.join(cwd, file)))) {
    return { cmd: "docker compose up", skip: "" };
  }
  return { cmd: "", skip: "no dev server configuration found" };
}

// One-time dependency installation command for the detected stack, or "" when
// the stack has no declarative install step.
export function getInstallCommand(cwd = ".") {
  switch (detectRuntime(cwd)) {
    case "node": {
      if (!hasNodeDependencies(cwd)) return "";
      const at = (rel) => existsSync(path.join(cwd, rel));
      switch (detectPackageManager(cwd)) {
        case "npm":
          return at("package-lock.json") || at("npm-shrinkwrap.json") ? "npm ci" : "npm install";
        case "pnpm":
          return at("pnpm-lock.yaml") ? "pnpm install --frozen-lockfile" : "pnpm install";
        case "yarn":
          return at("yarn.lock") ? "yarn install --frozen-lockfile" : "yarn install";
        case "bun":
          return at("bun.lock") || at("bun.lockb") ? "bun install --frozen-lockfile" : "bun install";
        default:
          return "";
      }
    }
    case "python": {
      const at = (rel) => existsSync(path.join(cwd, rel));
      // --locked needs a lockfile; a [tool.uv] project without one lets uv sync create it.
      if (isUvProject(cwd)) return at("uv.lock") ? "uv sync --locked" : "uv sync";
      // Poetry dev groups are not a [dev] extra, and the layers run through `poetry run` (#98).
      if (at("poetry.lock")) return "poetry install";
      let pyproject = "";
      try {
        pyproject = readFileSync(path.join(cwd, "pyproject.toml"), "utf8");
      } catch {
        // no pyproject.toml
      }
      // Only an installable project takes an editable install, and only a declared dev
      // extra takes [dev]; pip refuses ".[dev]" without setup.py or a [project] table (#98).
      if (/^\s*\[project\]/m.test(pyproject) || at("setup.py")) {
        return hasDevExtra(pyproject) ? `pip install -e ".[dev]"` : "pip install -e .";
      }
      const requirements = ["requirements.txt", "requirements-dev.txt"].filter(at);
      return requirements.length > 0 ? `pip install ${requirements.map((file) => `-r ${file}`).join(" ")}` : "";
    }
    case "go": return "go mod download";
    case "rust": return "cargo fetch";
    default: return "";
  }
}

// Regex that excludes dependency/venv/build dirs from compileall. Must match
// both separators: / on POSIX and \ on Windows paths.
export const PY_COMPILE_EXCLUDE = "(^|[/\\\\])(\\.?venv|env|node_modules|build|dist|__pycache__)([/\\\\]|$)";

// pytest exits 5 when it collects no tests: not a failure, but nothing verified (#97).
const NO_TESTS_COLLECTED = { 5: "pytest collected no tests" };

// The stack's verification chain for init.sh: an ordered list of steps, each
// with its own allowed exit codes, plus skipExitCodes (code -> reason) for exits
// that verified nothing and report SKIP. Steps with an args array run without a shell.
export function getVerifyChain(cwd = ".") {
  const runtime = detectRuntime(cwd);
  switch (runtime) {
    case "node": {
      const scripts = readNodeScripts(cwd);
      const pm = detectPackageManager(cwd);
      const chain = [];
      const add = (name) => {
        if (typeof scripts[name] === "string" && scripts[name].trim()) {
          chain.push({ cmd: `${pm} run ${name}`, allowedExitCodes: [0] });
        }
      };
      // `check` already runs lint, test and build; running them again doubled init.sh (#133).
      if (scripts.check) {
        add("check");
        return chain;
      }
      if (scripts.typecheck) add("typecheck");
      else if (scripts["type-check"]) add("type-check");
      add("lint");
      add("test");
      add("build");
      return chain;
    }
    case "python": {
      if (isUvProject(cwd)) {
        return [
          { cmd: "uv", args: ["run", "pytest", "-q"], allowedExitCodes: [0], skipExitCodes: NO_TESTS_COLLECTED },
          {
            cmd: "uv",
            args: ["run", "python", "-m", "compileall", "-q", "-x", PY_COMPILE_EXCLUDE, "."],
            allowedExitCodes: [0],
          },
        ];
      }
      const py = pythonInterpreter(cwd); // e.g. "python3", "python", or "py -3"
      if (!py) return [];
      const [interpreter, ...flags] = py.split(/\s+/).filter(Boolean);
      // argv steps run without a shell so the regex pipes survive Windows cmd.
      return [
        { cmd: interpreter, args: [...flags, "-m", "pytest", "-q"], allowedExitCodes: [0], skipExitCodes: NO_TESTS_COLLECTED },
        { cmd: interpreter, args: [...flags, "-m", "compileall", "-q", "-x", PY_COMPILE_EXCLUDE, "."], allowedExitCodes: [0] },
      ];
    }
    case "go": return [{ cmd: "go test ./...", allowedExitCodes: [0] }];
    case "rust": return [{ cmd: "cargo test", allowedExitCodes: [0] }];
    case "jvm": return [{ cmd: existsSync(path.join(cwd, "pom.xml")) ? "mvn test" : GRADLE_TEST, allowedExitCodes: [0] }];
    case "dotnet": return [{ cmd: "dotnet test", allowedExitCodes: [0] }];
    default: return [];
  }
}

export function buildPayload() {
  const runtime = detectRuntime();
  const layers = {};
  for (const layer of LAYERS) {
    layers[layer] = resolveLayer(runtime, layer);
  }
  return {
    runtime,
    packageManager: detectPackageManager(),
    layers,
    install: getInstallCommand(),
    verify: getVerifyChain(),
  };
}

// ---- CLI ---------------------------------------------------------------

const usage = [
  "usage: node scripts/stack-detect.mjs <mode> [args]",
  "",
  "  runtime           detected stack: node|python|go|rust|jvm|dotnet|none",
  "  package-manager   npm|pnpm|yarn|bun (node stacks only, empty otherwise)",
  "  layer <name>      direct command for lint|typecheck|test|build|e2e|dev, empty if unconfigured",
  "  layer-skip <name> skip reason for the layer, empty if configured",
  "  install           one-time dependency install command, empty if none",
  "  verify            verification chain commands, one per line",
  "  json              full detection payload as JSON",
].join("\n");

function main() {
  const [, , mode, ...rest] = process.argv;
  switch (mode) {
    case "runtime":
      console.log(detectRuntime());
      break;
    case "package-manager":
      console.log(detectPackageManager());
      break;
    case "layer": {
      const layer = rest[0];
      if (!LAYERS.includes(layer)) {
        console.error(`unknown layer ${layer ?? "<none>"} (expected one of ${LAYERS.join(", ")})`);
        process.exit(1);
      }
      console.log(resolveLayer(detectRuntime(), layer).cmd);
      break;
    }
    case "layer-skip": {
      const layer = rest[0];
      if (!LAYERS.includes(layer)) {
        console.error(`unknown layer ${layer ?? "<none>"} (expected one of ${LAYERS.join(", ")})`);
        process.exit(1);
      }
      console.log(resolveLayer(detectRuntime(), layer).skip);
      break;
    }
    case "install":
      console.log(getInstallCommand());
      break;
    case "verify":
      for (const step of getVerifyChain()) console.log(step.cmd);
      break;
    case "json":
      console.log(JSON.stringify(buildPayload(), null, 2));
      break;
    default:
      console.error(usage);
      process.exit(mode === "--help" || mode === "help" ? 0 : 1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
