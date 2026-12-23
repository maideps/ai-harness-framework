import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { adopt, copyCore, EXECUTABLE_FILES, HARNESS_ROOT, placeTemplates } from "../../scripts/create-harness.mjs";
import { generateHarnessDocs } from "../../scripts/harness-docs.mjs";
import { commitAll, git, run, verifyReviewed, write } from "./framework-check-helpers.mjs";

function fixture(name) {
  return mkdtempSync(path.join(os.tmpdir(), `cw-create-harness-${name}-`));
}

function cleanup(root) {
  rmSync(root, { recursive: true, force: true });
}

// H11 (2026-09-08 external review): create-harness used to copy the
// framework's own package.json byte-for-byte into every new adopter repo —
// same npm name, same publishConfig.access=public, same repository URL —
// so a fresh instance was indistinguishable from the framework itself.

test("adopt: a brand-new target gets an instance-specific, private, unlicensed package.json without bin (#130)", () => {
  const root = fixture("fresh");
  try {
    adopt(root, { skipExisting: true });
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
    const frameworkPkg = JSON.parse(readFileSync(path.join(HARNESS_ROOT, "package.json"), "utf8"));

    assert.notEqual(pkg.name, frameworkPkg.name);
    assert.equal(pkg.private, true);
    assert.equal(pkg.publishConfig, undefined);
    assert.equal(pkg.repository, undefined);
    assert.equal(pkg.version, "0.1.0");
    assert.equal(pkg.description, "TODO: describe your project");
    assert.equal(pkg.files, undefined);
    // #130: the framework's license, bin commands and publish gate are not the adopter's.
    assert.equal(pkg.license, "UNLICENSED");
    assert.equal(pkg.bin, undefined);
    assert.equal(pkg.scripts.prepublishOnly, undefined);
    // The reusable command surface must still come from the framework.
    const frameworkScripts = { ...frameworkPkg.scripts };
    delete frameworkScripts.prepublishOnly;
    assert.deepEqual(pkg.scripts, frameworkScripts);
  } finally {
    cleanup(root);
  }
});

test("adopt: an already-customized package.json is never rewritten", () => {
  const root = fixture("existing");
  try {
    mkdirSync(root, { recursive: true });
    const customPkg = { name: "my-own-app", version: "3.2.1", private: true, scripts: { build: "echo hi" } };
    writeFileSync(path.join(root, "package.json"), `${JSON.stringify(customPkg, null, 2)}\n`, "utf8");

    adopt(root, { skipExisting: true });

    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
    assert.deepEqual(pkg, customPkg);
  } finally {
    cleanup(root);
  }
});

// feat-027: the framework's own productRoots do not land in every new adopter's manifest;
// tests/ is included because it is a conventional product test directory.
test("adopt: a brand-new target starts with tests/ product-owned and the framework's classification", () => {
  const root = fixture("manifest");
  try {
    adopt(root, { skipExisting: true });
    const manifest = JSON.parse(readFileSync(path.join(root, ".harness", "manifest.json"), "utf8"));
    const frameworkManifest = JSON.parse(readFileSync(path.join(HARNESS_ROOT, ".harness", "manifest.json"), "utf8"));

    assert.deepEqual(manifest.productRoots, ["tests/"]);
    // feat-029: frameworkRepository marks the framework's own repository only.
    const expected = { ...frameworkManifest };
    delete expected.frameworkRepository;
    // feat-069: the startup token budget was measured on the framework's files, not the adopter's.
    delete expected.startupTokenBudget;
    // feat-081: closing with one note is on trial in the framework only.
    delete expected.singleNote;
    assert.deepEqual({ ...manifest, productRoots: frameworkManifest.productRoots }, expected);
  } finally {
    cleanup(root);
  }
});

// feat-029: carried into an adopter, frameworkRepository would make its test and e2e layers run
// the harness's own unit tests and adoption matrix on every check. In the framework repository
// the harness root has the key, so this proves the drop; run inside an adopter it holds trivially.
test("adopt: a brand-new target's manifest does not mark it as the framework repository", () => {
  const root = fixture("framework-flag");
  try {
    adopt(root, { skipExisting: true });
    const manifest = JSON.parse(readFileSync(path.join(root, ".harness", "manifest.json"), "utf8"));
    assert.ok(!("frameworkRepository" in manifest), JSON.stringify(manifest.frameworkRepository));
    // feat-069: nor does it inherit the framework's startupTokenBudget; an adopter sets its own.
    assert.ok(!("startupTokenBudget" in manifest), JSON.stringify(manifest.startupTokenBudget));
    // feat-081: nor singleNote; its session-handoff.md starts as a template to fill in.
    assert.ok(!("singleNote" in manifest), JSON.stringify(manifest.singleNote));
  } finally {
    cleanup(root);
  }
});

test("adopt: an existing adopter manifest keeps its productRoots", () => {
  const root = fixture("existing-manifest");
  try {
    adopt(root, { skipExisting: true });
    const manifestPath = path.join(root, ".harness", "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.productRoots = ["src/"];
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

    adopt(root, { skipExisting: true });

    assert.deepEqual(JSON.parse(readFileSync(manifestPath, "utf8")).productRoots, ["src/"]);
  } finally {
    cleanup(root);
  }
});

test("adopt: the sanitized name is derived from the target directory name", () => {
  const parent = fixture("naming");
  const root = path.join(parent, "My Cool Project!!");
  try {
    adopt(root, { skipExisting: true });
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
    assert.equal(pkg.name, "my-cool-project");
  } finally {
    cleanup(parent);
  }
});

// D-063: an adopter that activated multi-repo has scripts/verify-all in its own tree, and its
// self-tests and adoption matrix run create-harness from that tree. copyCore must not carry it.
test("copyCore: leaves an optional component's files out even when the source tree has them", () => {
  const source = fixture("core-source");
  const root = fixture("core-target");
  try {
    for (const rel of ["scripts/framework-check.mjs", "scripts/verify-all", "scripts/verify-all.mjs"]) {
      mkdirSync(path.dirname(path.join(source, rel)), { recursive: true });
      writeFileSync(path.join(source, rel), "// fixture\n", "utf8");
    }
    copyCore(root, { source });
    assert.ok(existsSync(path.join(root, "scripts", "framework-check.mjs")));
    assert.ok(!existsSync(path.join(root, "scripts", "verify-all")));
    assert.ok(!existsSync(path.join(root, "scripts", "verify-all.mjs")));
  } finally {
    cleanup(source);
    cleanup(root);
  }
});

// #24: a plain adopter must not acquire the multi-repo component (or any other optional
// component) unasked — only an explicit `components` opt-in places it.
test("adopt: a plain adoption places no optional-component files", () => {
  const root = fixture("plain");
  try {
    adopt(root, { skipExisting: true });
    assert.ok(!existsSync(path.join(root, "repositories")));
    assert.ok(!existsSync(path.join(root, "contracts")));
    assert.ok(!existsSync(path.join(root, "tasks")));
    assert.ok(!existsSync(path.join(root, "scripts", "verify-all")));
    assert.ok(!existsSync(path.join(root, "scripts", "verify-all.mjs")));
  } finally {
    cleanup(root);
  }
});

test("adopt: components opts into an optional component's templates", () => {
  const root = fixture("opt-in");
  try {
    adopt(root, { skipExisting: true, components: ["multi-repo"] });
    assert.ok(existsSync(path.join(root, "repositories", "example", "scripts", "verify.mjs")));
    assert.ok(existsSync(path.join(root, "scripts", "verify-all.mjs")));
    assert.ok(existsSync(path.join(root, "contracts", "README.md")));
  } finally {
    cleanup(root);
  }
});

test("placeTemplates: rerunning with the same component against an existing adopter only adds what's missing", () => {
  const root = fixture("activate-later");
  try {
    adopt(root, { skipExisting: true });
    assert.ok(!existsSync(path.join(root, "scripts", "verify-all.mjs")));
    const before = readFileSync(path.join(root, "AGENTS.md"), "utf8");
    const placed = placeTemplates(root, { skipExisting: true, components: ["multi-repo"] });
    assert.ok(placed.includes("scripts/verify-all.mjs"));
    assert.ok(existsSync(path.join(root, "scripts", "verify-all.mjs")));
    // Re-running the same activation is idempotent and never touches unrelated CORE files.
    const placedAgain = placeTemplates(root, { skipExisting: true, components: ["multi-repo"] });
    assert.deepEqual(placedAgain, []);
    assert.equal(readFileSync(path.join(root, "AGENTS.md"), "utf8"), before);
  } finally {
    cleanup(root);
  }
});

const NODE_FEATURE = "ghcr.io/devcontainers/features/node:1";

function devcontainerOf(root) {
  return JSON.parse(readFileSync(path.join(root, ".devcontainer", "devcontainer.json"), "utf8"));
}

test("adopt: the devcontainer component is opt-in and pins Node to the project's .nvmrc", () => {
  const plain = fixture("no-devcontainer");
  const root = fixture("devcontainer");
  try {
    adopt(plain);
    assert.ok(!existsSync(path.join(plain, ".devcontainer")));

    adopt(root, { components: ["devcontainer"] });
    const config = devcontainerOf(root);
    const nvmrc = readFileSync(path.join(HARNESS_ROOT, "templates", "nvmrc"), "utf8").trim();
    assert.deepEqual(config.features[NODE_FEATURE], { version: nvmrc });
    assert.ok("ghcr.io/anthropics/devcontainer-features/claude-code:1" in config.features);
    assert.equal(config.postCreateCommand, "bash .devcontainer/post-create.sh");
    // A fresh adopter is detected as node (the harness package.json), which needs no extra toolchain.
    assert.equal(Object.keys(config.features).filter((id) => id.includes("/python:") || id.includes("/go:")).length, 0);

    const postCreate = readFileSync(path.join(root, ".devcontainer", "post-create.sh"), "utf8");
    assert.ok(postCreate.startsWith("#!/bin/bash\n"));
    assert.match(postCreate, /npm install -g @openai\/codex @google\/gemini-cli/);
    assert.match(postCreate, /\.\/init\.sh/);
    assert.match(postCreate, /bash \.devcontainer\/register-mcp\.sh/);
    assert.ok(existsSync(path.join(root, ".devcontainer", "register-mcp.sh")));
  } finally {
    cleanup(plain);
    cleanup(root);
  }
});

test("adopt: the devcontainer gets the toolchain feature of the product already in the target", () => {
  const cases = [
    ["pyproject.toml", "ghcr.io/devcontainers/features/python:1", {}],
    ["go.mod", "ghcr.io/devcontainers/features/go:1", {}],
    ["Cargo.toml", "ghcr.io/devcontainers/features/rust:1", {}],
    ["pom.xml", "ghcr.io/devcontainers/features/java:1", { installMaven: "true" }],
    ["build.gradle.kts", "ghcr.io/devcontainers/features/java:1", { installGradle: "true" }],
    // A multi-project Gradle build with only settings.gradle(.kts) at the root (#143).
    ["settings.gradle.kts", "ghcr.io/devcontainers/features/java:1", { installGradle: "true" }],
    ["settings.gradle", "ghcr.io/devcontainers/features/java:1", { installGradle: "true" }],
    ["app.csproj", "ghcr.io/devcontainers/features/dotnet:2", {}],
  ];
  for (const [marker, feature, options] of cases) {
    const root = fixture(`devcontainer-${marker.replace(/\W/g, "")}`);
    try {
      writeFileSync(path.join(root, marker), "", "utf8");
      adopt(root, { skipExisting: true, components: ["devcontainer"] });
      assert.deepEqual(devcontainerOf(root).features[feature], options, marker);
    } finally {
      cleanup(root);
    }
  }
});

test("adopt: activating the devcontainer later never rewrites one the adopter already edited", () => {
  const root = fixture("devcontainer-edited");
  try {
    adopt(root, { skipExisting: true, components: ["devcontainer"] });
    const file = path.join(root, ".devcontainer", "devcontainer.json");
    const edited = `${JSON.stringify({ name: "mine", image: "custom", features: {} }, null, 2)}\n`;
    writeFileSync(file, edited, "utf8");
    writeFileSync(path.join(root, "pyproject.toml"), "", "utf8");
    adopt(root, { skipExisting: true, components: ["devcontainer"] });
    assert.equal(readFileSync(file, "utf8"), edited);
  } finally {
    cleanup(root);
  }
});

// feat-031 (D-042): a new adopter gets Claude Code deny rules for secret files, not {}.
test("adopt: places .claude/settings.json that denies reading secret files and grants nothing", () => {
  const root = fixture("claude-settings");
  try {
    adopt(root);
    const settings = JSON.parse(readFileSync(path.join(root, ".claude", "settings.json"), "utf8"));
    const deny = settings.permissions.deny;
    for (const rule of ["Read(**/.env)", "Read(**/.env.local)", "Read(~/.ssh/**)", "Read(~/.aws/**)", "Read(~/.git-credentials)"]) {
      assert.ok(deny.includes(rule), `missing deny rule ${rule}`);
    }
    // .env.example must stay readable: no rule may match every .env.* file.
    assert.ok(!deny.includes("Read(**/.env.*)"), "a .env.* wildcard would hide .env.example");
    assert.equal(settings.permissions.allow, undefined, "the shared file grants nothing");
    assert.equal(settings.sandbox, undefined, "the sandbox stays opt-in");
  } finally {
    cleanup(root);
  }
});

test("adopt: keeps an existing .claude/settings.json", () => {
  const root = fixture("claude-settings-existing");
  try {
    const file = path.join(root, ".claude", "settings.json");
    const own = `${JSON.stringify({ permissions: { allow: ["Bash(make *)"] } }, null, 2)}\n`;
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, own, "utf8");
    adopt(root, { skipExisting: true });
    assert.equal(readFileSync(file, "utf8"), own);
  } finally {
    cleanup(root);
  }
});

test("adopt: the mcp component is opt-in and gives Claude Code and Gemini the same servers", () => {
  const plain = fixture("no-mcp");
  const root = fixture("mcp");
  try {
    adopt(plain);
    assert.ok(!existsSync(path.join(plain, ".mcp.json")));
    assert.ok(!existsSync(path.join(plain, ".gemini")));

    adopt(root, { components: ["mcp"] });
    const claude = JSON.parse(readFileSync(path.join(root, ".mcp.json"), "utf8"));
    const gemini = JSON.parse(readFileSync(path.join(root, ".gemini", "settings.json"), "utf8"));
    assert.deepEqual(claude.mcpServers.context7, { command: "npx", args: ["-y", "@upstash/context7-mcp"] });
    assert.deepEqual(gemini.mcpServers, claude.mcpServers);
    // The mcp component alone brings no dev container.
    assert.ok(!existsSync(path.join(root, ".devcontainer")));
  } finally {
    cleanup(plain);
    cleanup(root);
  }
});

// register-mcp.sh is bash; on Windows `bash` may resolve to WSL, which cannot see this
// fixture's paths, so the run is left to the Linux CI job.
test("register-mcp.sh registers every command server in .mcp.json with codex", { skip: process.platform === "win32" }, () => {
  const root = fixture("register-mcp");
  try {
    adopt(root, { components: ["devcontainer", "mcp"] });
    const bin = path.join(root, "fake-bin");
    mkdirSync(bin);
    const log = path.join(root, "codex-calls.txt");
    writeFileSync(path.join(bin, "codex"), `#!/bin/bash\necho "$*" >> "${log}"\n`, { mode: 0o755 });
    const config = JSON.parse(readFileSync(path.join(root, ".mcp.json"), "utf8"));
    config.mcpServers.remote = { type: "http", url: "https://example.invalid/mcp" };
    writeFileSync(path.join(root, ".mcp.json"), JSON.stringify(config), "utf8");

    const result = spawnSync("bash", [".devcontainer/register-mcp.sh"], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
    });
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    assert.equal(readFileSync(log, "utf8"), "mcp add context7 -- npx -y @upstash/context7-mcp\n");
  } finally {
    cleanup(root);
  }
});

// feat-028: a python adopter's CI failed in `npm run setup` because the workflow only set up
// Node and the runner's system Python refuses `pip install` (PEP 668).
function ciWorkflowOf(root) {
  return readFileSync(path.join(root, ".github", "workflows", "ci.yml"), "utf8");
}

test("adopt: a python product's CI workflow sets up Python before the setup step", () => {
  const root = fixture("ci-python");
  try {
    writeFileSync(path.join(root, "pyproject.toml"), "", "utf8");
    adopt(root, { skipExisting: true });
    const workflow = ciWorkflowOf(root);
    // Pinned to a commit SHA with the version as a comment, never a tag (#144, arch-010).
    assert.match(workflow, /- uses: actions\/setup-python@[0-9a-f]{40} # v5\.\d+\.\d+\n\s+with:\n\s+python-version: "3\.12"\n/);
    assert.ok(workflow.indexOf("setup-node") < workflow.indexOf("setup-python"));
    assert.ok(workflow.indexOf("setup-python") < workflow.indexOf("npm run setup --if-present"));
  } finally {
    cleanup(root);
  }
});

test("adopt: the CI workflow takes the Python version from .python-version when present", () => {
  const root = fixture("ci-python-version");
  try {
    writeFileSync(path.join(root, "requirements.txt"), "", "utf8");
    writeFileSync(path.join(root, ".python-version"), "3.11\n", "utf8");
    adopt(root, { skipExisting: true });
    assert.match(ciWorkflowOf(root), /python-version-file: \.python-version\n/);
  } finally {
    cleanup(root);
  }
});

test("adopt: uv Python products install uv before running project setup", () => {
  const root = fixture("ci-python-uv");
  try {
    writeFileSync(path.join(root, "pyproject.toml"), "[project]\nname = \"x\"\n\n[tool.uv]\n", "utf8");
    adopt(root, { skipExisting: true });
    const workflow = ciWorkflowOf(root);
    assert.ok(workflow.indexOf("setup-python") < workflow.indexOf("setup-uv"));
    assert.ok(workflow.indexOf("setup-uv") < workflow.indexOf("npm run setup --if-present"));
    assert.match(workflow, /astral-sh\/setup-uv@[0-9a-f]{40} # v7\.\d+\.\d+\n/);
    // Every action in the workflow an adopter receives is SHA-pinned, the template's included.
    const uses = workflow.match(/uses:\s*\S+/g) ?? [];
    assert.ok(uses.length >= 4, uses.join(", "));
    for (const step of uses) assert.match(step, /@[0-9a-f]{40}$/, step);
  } finally {
    cleanup(root);
  }
});

test("adopt: other stacks and an existing CI workflow get no setup-python step", () => {
  const goRoot = fixture("ci-go");
  const existingRoot = fixture("ci-existing");
  try {
    writeFileSync(path.join(goRoot, "go.mod"), "", "utf8");
    adopt(goRoot, { skipExisting: true });
    assert.equal(ciWorkflowOf(goRoot), readFileSync(path.join(HARNESS_ROOT, "templates", "ci.yml"), "utf8"));

    const own = "name: mine\n";
    mkdirSync(path.join(existingRoot, ".github", "workflows"), { recursive: true });
    writeFileSync(path.join(existingRoot, ".github", "workflows", "ci.yml"), own, "utf8");
    writeFileSync(path.join(existingRoot, "pyproject.toml"), "", "utf8");
    adopt(existingRoot, { skipExisting: true });
    assert.equal(ciWorkflowOf(existingRoot), own);
  } finally {
    cleanup(goRoot);
    cleanup(existingRoot);
  }
});

test("create-harness: a new project ignores .env and .env.*, not .env.example; an existing .gitignore is kept (feat-061)", () => {
  const root = fixture("env-ignore");
  try {
    adopt(root);
    spawnSync("git", ["init", "-q"], { cwd: root });
    const ignored = (file) => spawnSync("git", ["check-ignore", "--no-index", "-q", file], { cwd: root }).status === 0;
    assert.ok(ignored(".env"));
    assert.ok(ignored(".env.local"));
    assert.ok(!ignored(".env.example"));
  } finally {
    cleanup(root);
  }
  const existing = fixture("env-ignore-existing");
  try {
    writeFileSync(path.join(existing, ".gitignore"), "dist/\n", "utf8");
    adopt(existing, { skipExisting: true }); // as the create-harness CLI always calls it
    assert.equal(readFileSync(path.join(existing, ".gitignore"), "utf8"), "dist/\n", "create-harness never overwrites a .gitignore");
  } finally {
    cleanup(existing);
  }
});

// #129: harness-docs parsed an existing package.json with a BOM after CORE and the templates were
// copied, so adoption stopped halfway; a malformed one did the same.
test("adopt: an existing package.json with a UTF-8 BOM is kept and adoption completes (#129)", () => {
  const root = fixture("bom");
  const pkg = `﻿${JSON.stringify({ name: "with-bom", scripts: { build: "echo hi" } }, null, 2)}\n`;
  try {
    writeFileSync(path.join(root, "package.json"), pkg, "utf8");
    adopt(root, { skipExisting: true });
    assert.equal(readFileSync(path.join(root, "package.json"), "utf8"), pkg);
    assert.match(readFileSync(path.join(root, "docs", "HARNESS.md"), "utf8"), /`npm run build`/);
    assert.ok(existsSync(path.join(root, ".harness", "state")));
    assert.ok(existsSync(path.join(root, "claude-progress.md")));
  } finally {
    cleanup(root);
  }
});

test("adopt: a package.json that is not valid JSON is refused before anything is copied (#129)", () => {
  const root = fixture("bad-package");
  try {
    writeFileSync(path.join(root, "package.json"), "{ \"name\": \"broken\",\n", "utf8");
    assert.throws(() => adopt(root, { skipExisting: true }), /package\.json is not valid JSON .*nothing was copied/);
    assert.deepEqual(readdirSync(root), ["package.json"]);
  } finally {
    cleanup(root);
  }
});

const cli = (cwd, ...args) =>
  spawnSync(process.execPath, [path.join(HARNESS_ROOT, "scripts", "create-harness.mjs"), ...args], { cwd, encoding: "utf8" });

// #128: every argument but --with was the target, so --help scaffolded into ./--help.
test("create-harness CLI: --help and -h print usage; unknown options and a --with without a name fail, creating nothing (#128)", () => {
  const cwd = fixture("cli-args");
  try {
    for (const flag of ["--help", "-h"]) {
      const result = cli(cwd, flag);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /usage: node scripts\/create-harness\.mjs <target-dir>/);
    }
    for (const args of [["--bogus", "mydir"], ["mydir", "--with"], ["--with=", "mydir"], ["mydir", "--with", "--dry-run"]]) {
      const result = cli(cwd, ...args);
      assert.equal(result.status, 1, `${args.join(" ")}: ${result.stdout}`);
      assert.deepEqual(readdirSync(cwd), [], args.join(" "));
    }
  } finally {
    cleanup(cwd);
  }
});

test("create-harness CLI: --with=<component> activates the component and keeps the target (#128)", () => {
  const cwd = fixture("cli-with-equals");
  try {
    const result = cli(cwd, "--with=mcp", "mydir");
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(readdirSync(cwd), ["mydir"]);
    assert.ok(existsSync(path.join(cwd, "mydir", ".mcp.json")));
  } finally {
    cleanup(cwd);
  }
});

test("create-harness: places the autonomy policy with the safe default (feat-065)", () => {
  const root = fixture("autonomy");
  try {
    adopt(root);
    const policy = JSON.parse(readFileSync(path.join(root, ".harness", "autonomy.json"), "utf8"));
    assert.equal(policy.merge, "ask");
    assert.equal(policy.continue, "ask");
    assert.deepEqual(policy.stopFor, ["spend", "redeclare", "gate-fails-twice", "ci-fails-twice", "destructive"]);
  } finally {
    cleanup(root);
  }
});

test("create-harness: writes a Claude Code wrapper for every skill and never overwrites an existing .claude/skills file (feat-071)", async () => {
  const { wrapperText, skillDescription } = await import("../../scripts/skill-wrappers.mjs");
  const root = fixture("skill-wrappers");
  try {
    const mine = "---\nname: review\ndescription: our own review\n---\nOurs.\n";
    mkdirSync(path.join(root, ".claude", "skills", "review"), { recursive: true });
    writeFileSync(path.join(root, ".claude", "skills", "review", "SKILL.md"), mine);
    const result = adopt(root, { skipExisting: true });
    const skills = readdirSync(path.join(root, "skills"));
    assert.ok(skills.length > 0);
    for (const name of skills) {
      const file = path.join(root, ".claude", "skills", name, "SKILL.md");
      if (name === "review") {
        assert.equal(readFileSync(file, "utf8"), mine);
        continue;
      }
      assert.equal(readFileSync(file, "utf8"), wrapperText(name, skillDescription(root, name)));
    }
    assert.equal(result.skillWrappers.length, skills.length - 1);
    assert.ok(!result.skillWrappers.includes(".claude/skills/review/SKILL.md"));
    assert.deepEqual(result.skillWrapperClashes, [".claude/skills/review/SKILL.md"]);
  } finally {
    cleanup(root);
  }
});

// #142: on Windows (core.fileMode=false) an adopter's first commit recorded init.sh, the shims
// and the hooks as 100644, so ./init.sh failed with "Permission denied" on Linux and macOS.
const indexMode = (root, file) => spawnSync("git", ["ls-files", "-s", "--", file], { cwd: root, encoding: "utf8" }).stdout.split(" ")[0];

test("adopt: in a git repository the files the harness runs directly are staged as 100755, on any OS (#142)", () => {
  const root = fixture("exec-bit");
  try {
    assert.equal(spawnSync("git", ["init", "-q"], { cwd: root }).status, 0);
    // Git for Windows' default, set everywhere so the test sees what a Windows adopter sees.
    spawnSync("git", ["config", "core.fileMode", "false"], { cwd: root });
    const result = adopt(root, { skipExisting: true });
    assert.equal(result.executablesStaged, true);
    assert.deepEqual(result.executables, EXECUTABLE_FILES);
    for (const file of EXECUTABLE_FILES) assert.equal(indexMode(root, file), "100755", file);
  } finally {
    cleanup(root);
  }
});

test("adopt: a file the target already had is not staged; outside git the next steps print the command (#142)", () => {
  const repo = fixture("exec-bit-existing");
  const plain = fixture("exec-bit-plain");
  try {
    assert.equal(spawnSync("git", ["init", "-q"], { cwd: repo }).status, 0);
    writeFileSync(path.join(repo, "init.sh"), "#!/usr/bin/env bash\necho mine\n", "utf8");
    const result = adopt(repo, { skipExisting: true });
    assert.ok(!result.executables.includes("init.sh"));
    assert.equal(indexMode(repo, "init.sh"), "", "the adopter's own init.sh stays unstaged");
    assert.equal(indexMode(repo, "scripts/check-arch.sh"), "100755");

    const output = cli(plain, plain);
    assert.equal(output.status, 0, output.stderr);
    assert.doesNotMatch(output.stdout, /Staged with the executable bit/);
    assert.match(output.stdout, /git add --chmod=\+x -- init\.sh scripts\/check-arch\.sh .*scripts\/hooks\/pre-push/);
  } finally {
    cleanup(repo);
    cleanup(plain);
  }
});

// In an adopter (selftest --full) git lists the adopter's own files, so only the framework's
// own repository, marked by frameworkRepository in its manifest, can compare.
test("EXECUTABLE_FILES is exactly the set of files the framework repository tracks as 100755 (#142)", (t) => {
  const manifest = JSON.parse(readFileSync(path.join(HARNESS_ROOT, ".harness", "manifest.json"), "utf8"));
  const listed = spawnSync("git", ["ls-files", "-s"], { cwd: HARNESS_ROOT, encoding: "utf8" });
  if (manifest.frameworkRepository !== true || listed.status !== 0) {
    t.skip("only the framework's own git checkout records the modes to compare");
    return;
  }
  const executable = listed.stdout.split("\n").filter((line) => line.startsWith("100755 ")).map((line) => line.split("\t")[1]);
  assert.deepEqual([...executable].sort(), [...EXECUTABLE_FILES].sort());
});

// feat-082 (D-085): with the shipped templates, a new project's first feature closes without a
// line written by hand in docs/quality-document.md.
test("adopt: a new project closes its first feature with the shipped templates (feat-082)", () => {
  const root = fixture("first-feature");
  const read = (rel) => readFileSync(path.join(root, rel), "utf8");
  const ok = (result) => (assert.equal(result.exit, 0, result.output), result);
  try {
    adopt(root, { skipExisting: true });
    write(root, "README.md", "# Greeter\n\nIt greets.\n\n## Quick Start\n\n`npm run check`\n\n## Usage\n\nSee [the commands](docs/HARNESS.md).\n\n## License\n\nMIT\n");
    write(root, "docs/PRODUCT.md", "# Product\n\nIt greets.\n");
    write(root, "docs/quality-document.md", read("docs/quality-document.md").replace(/^\| module-or-surface-name .*$/m, "| app/ | B | B | B | A | A |"));
    write(root, "feature_list.json", `${JSON.stringify({ features: [{
      id: "feat-001", name: "Greet", behavior: "The app says hi.", verification: "node --test checks the greeting.", dependencies: [],
      layers: [{ label: "Static checks", cmd: "node scripts/framework-check.mjs lint", repair: "r" }, { label: "Tests", cmd: "node --test app/greet.test.cjs", repair: "r" }],
    }] }, null, 2)}\n`);
    generateHarnessDocs(root);
    git(root, "init", "-q", "-b", "main");
    git(root, "config", "user.email", "test@example.com");
    git(root, "config", "user.name", "Test");
    ok(run(root, "progress-update"));
    commitAll(root, "adopt the harness");
    const quality = read("docs/quality-document.md");

    ok(run(root, "activate", ["feat-001", "--skip-clarify"]));
    write(root, "app/greet.cjs", "module.exports = () => 'hi';\n");
    write(root, "app/greet.test.cjs", "require('node:test')('greets', () => require('node:assert').equal(require('./greet.cjs')(), 'hi'));\n");
    const manifest = JSON.parse(read(".harness/manifest.json"));
    write(root, ".harness/manifest.json", `${JSON.stringify({ ...manifest, productRoots: ["app/"] }, null, 2)}\n`);
    write(root, "README.md", read("README.md").replace("It greets.", "It greets with hi."));
    commitAll(root, "feat: greet with hi");
    ok(verifyReviewed(root, ["feat-001"]));
    ok(run(root, "progress-new", ["Greet"]));
    const note = `progress/${readdirSync(path.join(root, "progress")).find((name) => /^001-/.test(name))}`;
    write(root, note, read(note).replace(/^- Mistakes caught:.*$/m, "- Mistakes caught: none"));
    ok(run(root, "progress-update"));
    commitAll(root, "close feat-001");

    const closed = ok(run(root, "clean-state-check")).output;
    assert.match(closed, /\[PASS\] docs\/quality-document\.md lists the features that passed the gate/);
    const block = /(<!-- BEGIN GENERATED VERIFIED FEATURES -->\r?\n)[\s\S]*?(<!-- END GENERATED VERIFIED FEATURES -->)/;
    assert.match(read("docs/quality-document.md").match(block)[0], /- feat-001 — Greet: PASS at \w+ .*; Tests PASS; review by subagent/);
    assert.equal(read("docs/quality-document.md").replace(block, "$1$2"), quality.replace(block, "$1$2"), "nothing around the block was written");
  } finally {
    cleanup(root);
  }
});
