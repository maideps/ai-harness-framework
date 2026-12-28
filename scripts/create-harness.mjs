#!/usr/bin/env node

// create-harness — generates an adopter repository from the seam manifest
// (feat-006). The manifest is the single source of truth: CORE ships as-is,
// templates are placed at their declared {from, to} destinations, and runtime
// instance surfaces are created. Never overwrites existing files — adoption is
// idempotent by construction (the lidr-style never-overwrite rule).
//
//   node scripts/create-harness.mjs <target-dir> [--with <component>]...
//   npx create-harness <target-dir>          (after publish)
//   node scripts/create-harness.mjs --help

import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateHarnessDocs } from "./harness-docs.mjs";
import { skillNames } from "./harness-report.mjs";
import { applySkillWrappers, planSkillWrappers } from "./skill-wrappers.mjs";
import { detectRuntime, hasGradleBuild, isUvProject } from "./stack-detect.mjs";

export const HARNESS_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function loadManifest() {
  return JSON.parse(readFileSync(path.join(HARNESS_ROOT, ".harness", "manifest.json"), "utf8"));
}

// `rel` is the repository-relative path of `src` ("scripts/"), so `skip` sees paths in the
// manifest's own form ("scripts/verify-all").
function copyRecursive(src, dest, { skipExisting = false, skip = () => false, rel = "" } = {}) {
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    const relPath = `${rel}${entry.name}`;
    if (entry.isDirectory()) {
      copyRecursive(srcPath, destPath, { skipExisting, skip, rel: `${relPath}/` });
    } else if (skip(relPath) || (skipExisting && existsSync(destPath))) {
      continue;
    } else {
      copyFileSync(srcPath, destPath);
    }
  }
}

// Copy every CORE surface (exact files and directories) into the target. Files that belong
// to an optional component stay out even when the source tree has them: an adopter that
// activated multi-repo runs create-harness (its self-tests, the adoption matrix) from its own
// tree, whose scripts/ holds verify-all. Only placeTemplates' components opt-in places those
// (D-063). `source` defaults to this harness; tests point it at a fixture tree.
export function copyCore(root, { skipExisting = false, source = HARNESS_ROOT } = {}) {
  const manifest = loadManifest();
  const skip = (rel) => optionalComponentFor(manifest, rel) !== null;
  const copied = [];
  for (const surface of manifest.core) {
    const src = path.join(source, surface);
    if (!existsSync(src) || skip(surface)) continue;
    const dest = path.join(root, surface);
    if (surface.endsWith("/")) {
      copyRecursive(src, dest.replace(/[\\/]$/, ""), { skipExisting, skip, rel: surface });
    } else {
      mkdirSync(path.dirname(dest), { recursive: true });
      if (skipExisting && existsSync(dest)) continue;
      copyFileSync(src, dest);
    }
    copied.push(surface);
  }
  return copied;
}

// A template destination belongs to an optional component when it matches one of that
// component's declared markers (prefix match for a "/"-suffixed marker, exact otherwise).
export function optionalComponentFor(manifest, to) {
  for (const component of manifest.optionalComponents ?? []) {
    for (const marker of component.markers ?? []) {
      if (marker.endsWith("/") ? to.startsWith(marker) : to === marker) return component.name;
    }
  }
  return null;
}

// Every optional component's declared name, for validating --with/components input.
export function optionalComponentNames(manifest = loadManifest()) {
  return (manifest.optionalComponents ?? []).map((component) => component.name);
}

// Place every copy-kind template at its declared destination. Optional-component templates
// (manifest.optionalComponents' markers) are skipped unless the component is explicitly
// requested via `components` — a fresh adopter gets none of them by default, so a plain
// single-repo project never acquires, say, the multi-repo control plane unasked (#24).
// Pass `components` again (or rerun with the same flag) against an existing adopter to
// activate one later: already-placed files are left alone by skipExisting, so only the
// component's still-missing files are added.
export function placeTemplates(root, { skipExisting = false, components = [] } = {}) {
  const manifest = loadManifest();
  const wanted = new Set(components);
  const placed = [];
  for (const entry of manifest.templates) {
    if (typeof entry === "string" || entry.keep) continue;
    const component = optionalComponentFor(manifest, entry.to);
    if (component && !wanted.has(component)) continue;
    const src = path.join(HARNESS_ROOT, entry.from);
    const dest = path.join(root, entry.to);
    if (!existsSync(src)) continue;
    mkdirSync(path.dirname(dest), { recursive: true });
    if (skipExisting && existsSync(dest)) continue;
    copyFileSync(src, dest);
    placed.push(entry.to);
  }
  return placed;
}

// package.json is CORE (its "scripts"/"bin"/"engines" must stay in sync with
// the framework's own), but its identity fields are not: copying it verbatim
// into a brand-new adopter repo leaves that repo named after the framework
// itself, publishable to npm as the framework's own package, and licensed
// as if the adopter's own content were the framework's MIT-licensed output
// (2026-09-08 external review, finding H11). Only touches package.json when
// this adopt() run is what just created it — an already-customized adopter
// package.json (skipExisting path) is never rewritten.
function instantiatePackageJson(root, { wasFreshlyCreated }) {
  if (!wasFreshlyCreated) return;
  const pkgPath = path.join(root, "package.json");
  if (!existsSync(pkgPath)) return;
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  const instanceName =
    path
      .basename(root)
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "my-project";
  pkg.name = instanceName;
  pkg.version = "0.1.0";
  pkg.private = true;
  pkg.description = "TODO: describe your project";
  // The framework's MIT license, its bin commands and its publish gate are the framework
  // package's own; kept, an adopter that later drops "private" would publish them as its own (#130).
  pkg.license = "UNLICENSED";
  delete pkg.files;
  delete pkg.publishConfig;
  delete pkg.repository;
  delete pkg.bin;
  if (pkg.scripts) delete pkg.scripts.prepublishOnly;
  writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
}

// The manifest is CORE, but its productRoots list the framework repository's own
// product-owned files (publish.yml, repo-completion-plan.md), which an adopter does not
// have. A fresh adopter starts with none and declares its own (feat-027). It also loses
// frameworkRepository, which makes the test and e2e layers test the harness itself on every
// check (feat-029), startupTokenBudget, which was measured on the framework's own
// startup files; an adopter sets its own from npm run context-cost (feat-069), and singleNote,
// whose templates are not written yet (feat-081). Same rule as package.json: only a manifest
// this adopt() run just created is touched.
function instantiateManifest(root, { wasFreshlyCreated }) {
  if (!wasFreshlyCreated) return;
  const manifestPath = path.join(root, ".harness", "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.productRoots = ["tests/"];
  delete manifest.frameworkRepository;
  delete manifest.startupTokenBudget;
  delete manifest.singleNote;
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
}

// Create the runtime/generated instance surfaces the manifest expects to
// exist in an operating repository.
export function createRuntimeSurfaces(root) {
  const write = (rel, content) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    if (!existsSync(path.join(root, rel))) {
      writeFileSync(path.join(root, rel), content, "utf8");
    }
  };
  mkdirSync(path.join(root, ".harness", "trails"), { recursive: true });
  mkdirSync(path.join(root, ".harness", "state"), { recursive: true });
  mkdirSync(path.join(root, "progress"), { recursive: true });
  if (!existsSync(path.join(root, "docs", "HARNESS.md"))) {
    generateHarnessDocs(root);
  }
  write(".harness/traces/.gitkeep", "");
  write(".harness/trails/.gitkeep", "");
  write(".harness/reviews/.gitkeep", "");
  write("package-lock.json", "{}\n");
  write("claude-progress.md", "# Claude Progress\n\nCompatibility alias for PROGRESS.md.\n");
}

// Dev container features that install each product stack's toolchain (feat-024). Node is
// always present because the harness itself runs on it.
const STACK_FEATURES = {
  python: ["ghcr.io/devcontainers/features/python:1", {}],
  go: ["ghcr.io/devcontainers/features/go:1", {}],
  rust: ["ghcr.io/devcontainers/features/rust:1", {}],
  dotnet: ["ghcr.io/devcontainers/features/dotnet:2", {}],
};

function stackFeature(root, runtime) {
  if (runtime === "jvm") {
    // The same Gradle test as stack detection: a root settings.gradle(.kts) alone counts (#143).
    return ["ghcr.io/devcontainers/features/java:1", hasGradleBuild(root) ? { installGradle: "true" } : { installMaven: "true" }];
  }
  return STACK_FEATURES[runtime] ?? null;
}

// The devcontainer template is stack-neutral; when this run just placed it, pin its Node to
// the project's .nvmrc and add the toolchain of the product already in the target directory.
// A devcontainer.json the adopter already had is never rewritten.
function instantiateDevcontainer(root, { wasFreshlyCreated }) {
  if (!wasFreshlyCreated) return;
  const file = path.join(root, ".devcontainer", "devcontainer.json");
  const config = JSON.parse(readFileSync(file, "utf8"));
  const nvmrc = path.join(root, ".nvmrc");
  if (existsSync(nvmrc)) {
    const version = readFileSync(nvmrc, "utf8").trim().replace(/^v/, "");
    if (version) config.features["ghcr.io/devcontainers/features/node:1"] = { version };
  }
  const feature = stackFeature(root, detectRuntime(root));
  if (feature) config.features[feature[0]] = feature[1];
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, "utf8");
}

// The CI template only sets up Node. For a python product, `npm run setup` runs
// `pip install -e ".[dev]"`, which the runner's system Python refuses (PEP 668), so a
// freshly placed workflow gets actions/setup-python before the setup step (feat-028).
// Other stacks' runners already have a toolchain their install command works with.
// A ci.yml the adopter already had is never rewritten.
const CI_SETUP_STEP = "      - name: Install and set up project\n";

function instantiateCiWorkflow(root, { wasFreshlyCreated }) {
  if (!wasFreshlyCreated || detectRuntime(root) !== "python") return;
  const file = path.join(root, ".github", "workflows", "ci.yml");
  const version = existsSync(path.join(root, ".python-version"))
    ? "python-version-file: .python-version"
    : 'python-version: "3.12"';
  // Pinned to commit SHAs like the shipped template, with the version as a comment (#144,
  // arch-010).
  const steps = [
    `      - uses: actions/setup-python@a26af69be951a213d495a4c3e4e4022e16d87065 # v5.6.0\n        with:\n          ${version}\n`,
    ...(isUvProject(root) ? ["      - uses: astral-sh/setup-uv@37802adc94f370d6bfd71619e3f0bf239e1f3b78 # v7.6.0\n"] : []),
  ].join("\n");
  const workflow = readFileSync(file, "utf8");
  writeFileSync(file, workflow.replace(CI_SETUP_STEP, `${steps}\n${CI_SETUP_STEP}`), "utf8");
}

// A package.json the target already has is kept, and harness-docs reads it once CORE and the
// templates are in place: a malformed one stopped adoption halfway, with no docs/HARNESS.md or
// .harness/state (#129). It is checked before anything is copied. A leading BOM is fine.
function assertReadablePackageJson(root) {
  const pkgPath = path.join(root, "package.json");
  if (!existsSync(pkgPath)) return;
  try {
    JSON.parse(readFileSync(pkgPath, "utf8").replace(/^﻿/, ""));
  } catch (err) {
    throw new Error(`${pkgPath} is not valid JSON (${err.message}). Fix it and rerun; nothing was copied.`);
  }
}

// Files the harness runs directly (./init.sh, the shell shims, the git hooks); 100755 in this
// repository. Git for Windows (core.fileMode=false) records a copy as 100644, so an adopter's
// first commit made ./init.sh fail with "Permission denied" on Linux and macOS (#142).
export const EXECUTABLE_FILES = [
  "init.sh",
  "scripts/check-arch.sh",
  "scripts/clean-state-check.sh",
  "scripts/session-trace.sh",
  "scripts/verify-feature.sh",
  "scripts/hooks/commit-msg",
  "scripts/hooks/pre-commit",
  "scripts/hooks/pre-push",
];

// Sets the bit on the files this run placed: on disk, and in a git work tree also in the index
// (git add --chmod=+x), whatever core.fileMode says. Files the target already had are left
// alone, so an adopter's own edits are never staged. Outside a repository nothing is staged
// and main() prints the command to run after git init.
function markExecutables(root, placed) {
  for (const file of placed) chmodSync(path.join(root, file), 0o755);
  if (placed.length === 0) return false;
  const inWorkTree = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: root, encoding: "utf8" });
  if (inWorkTree.status !== 0 || inWorkTree.stdout.trim() !== "true") return false;
  return spawnSync("git", ["add", "--chmod=+x", "--", ...placed], { cwd: root, encoding: "utf8" }).status === 0;
}

// Full adoption: CORE + templates + runtime surfaces. `components` opts into optional
// components (by name, e.g. "multi-repo"); omit it for a plain single-repo adopter.
export function adopt(root, { skipExisting = false, components = [] } = {}) {
  if (skipExisting) assertReadablePackageJson(root);
  mkdirSync(root, { recursive: true });
  const hadExecutable = new Set(EXECUTABLE_FILES.filter((file) => existsSync(path.join(root, file))));
  const core = copyCore(root, { skipExisting });
  const executables = EXECUTABLE_FILES.filter((file) => !hadExecutable.has(file) && existsSync(path.join(root, file)));
  const executablesStaged = markExecutables(root, executables);
  instantiatePackageJson(root, { wasFreshlyCreated: core.includes("package.json") });
  instantiateManifest(root, { wasFreshlyCreated: core.includes(".harness/manifest.json") });
  const templates = placeTemplates(root, { skipExisting, components });
  instantiateDevcontainer(root, { wasFreshlyCreated: templates.includes(".devcontainer/devcontainer.json") });
  instantiateCiWorkflow(root, { wasFreshlyCreated: templates.includes(".github/workflows/ci.yml") });
  createRuntimeSurfaces(root);
  // Claude Code offers .claude/skills/ as /name (feat-071). Only missing wrappers are written,
  // like every other file here; a stale one is reported by lint, refreshed by skills-sync.
  const wrapperPlan = planSkillWrappers(root, skillNames(root));
  const wrappers = wrapperPlan.filter((item) => item.action === "add");
  applySkillWrappers(root, wrappers);
  return {
    core,
    templates,
    executables,
    executablesStaged,
    skillWrappers: wrappers.map((item) => item.file),
    skillWrapperClashes: wrapperPlan.filter((item) => item.action === "clash").map((item) => item.file),
  };
}

const USAGE = "usage: node scripts/create-harness.mjs <target-dir> [--with <component>|--with=<component>]...";

// Only --with, --with=<name> and --help/-h are options; any other "-" argument is refused
// rather than taken as the target directory (#128).
function main() {
  const args = process.argv.slice(2);
  const components = [];
  const positional = [];
  const fail = (message) => {
    console.error(message);
    console.error(USAGE);
    process.exit(1);
  };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--help" || arg === "-h") {
      console.log(USAGE);
      console.log(`  optional components: ${optionalComponentNames().join(", ") || "none"}`);
      return;
    }
    if (arg === "--with" || arg.startsWith("--with=")) {
      const name = arg === "--with" ? args[(i += 1)] : arg.slice("--with=".length);
      if (!name || name.startsWith("-")) fail("--with needs a component name");
      components.push(name);
    } else if (arg.startsWith("-")) {
      fail(`unknown option ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  const target = positional[0];
  if (!target) fail("missing <target-dir>");
  const known = optionalComponentNames();
  for (const name of components) {
    if (!known.includes(name)) {
      console.error(`unknown optional component "${name}" (known: ${known.join(", ") || "none"})`);
      process.exit(1);
    }
  }
  const root = path.resolve(target);
  let result;
  try {
    result = adopt(root, { skipExisting: true, components });
  } catch (err) {
    console.error(`create-harness: ${err.message}`);
    process.exit(1);
  }
  console.log(`=== create-harness: ${root} ===`);
  console.log(`  CORE surfaces copied: ${result.core.length}`);
  console.log(`  Templates placed: ${result.templates.length}`);
  console.log(`  Claude Code skill wrappers written to .claude/skills/: ${result.skillWrappers.length}`);
  if (result.skillWrapperClashes.length > 0) {
    console.log("  Kept, not written by npm run skills-sync but named like a skill (rename yours so Claude Code finds the skill; lint fails until then):");
    for (const file of result.skillWrapperClashes) console.log(`    ${file}`);
  }
  if (result.executablesStaged) {
    console.log(`  Staged with the executable bit (git add --chmod=+x), so they commit as 100755: ${result.executables.join(", ")}`);
  }
  if (components.length > 0) console.log(`  Optional components activated: ${components.join(", ")}`);
  console.log("  Existing files were never overwritten.");
  console.log("  Rerun with --with <component> any time to activate one later — already-placed files are left alone.");
  console.log("");
  console.log("  Next steps:");
  console.log("  1. Review and customize the project docs, README, and feature list.");
  console.log("  2. Declare product directories in .harness/manifest.json productRoots.");
  console.log(
    "  3. A new package.json was given a private, instance-specific name and license " +
      "\"UNLICENSED\" — set its license, and review LICENSE: it was copied as MIT (the " +
      "framework's own license). If this project's content isn't MIT, replace LICENSE with " +
      "your own before publishing anything."
  );
  console.log("  4. Run node scripts/framework-check.mjs progress-update after customizing feature declarations.");
  console.log("  5. Run ./init.sh, then npm run check.");
  if (result.executables.length > 0 && !result.executablesStaged) {
    // Not staged (no git repository yet): on Windows the first commit would record them 100644 (#142).
    console.log(`  6. Before the first commit (after git init if this is not a repository yet), so these commit as executable: git add --chmod=+x -- ${result.executables.join(" ")}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
