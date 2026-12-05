import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Helpers shared by the framework-check self-test files (feat-075). The tests were one file;
// node --test runs the tests of one file one after another but separate files in parallel, so they
// are split by area and what two or more of them use lives here. This module is not a test file:
// the selftest runner only runs *.selftest.mjs and *.smoke.mjs.

// scripts/framework-check.mjs is a monolithic CLI (fail() calls process.exit
// directly, every mode reads relative to process.cwd()) rather than a module
// of pure exported functions. Unit-testing its rules in isolation means
// spawning it against small fixture repositories and asserting on exit code
// + output — the same technique scripts/adoption-matrix.mjs already uses to
// exercise check-arch and verify-feature in throwaway directories.

export const RUNNER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "framework-check.mjs");

export function fixture() {
  return mkdtempSync(path.join(os.tmpdir(), "cw-framework-check-"));
}

export function write(root, rel, content) {
  const dest = path.join(root, rel);
  mkdirSync(path.dirname(dest), { recursive: true });
  writeFileSync(dest, content, "utf8");
}

export function run(root, mode, args = [], env = {}, { unset = [] } = {}) {
  // ./init.sh runs this suite with CW_INIT_SH=1 set, which turns lint's placeholder check
  // into a warning. Drop it from the inherited environment so a test only sees it when it
  // passes it explicitly; otherwise the #23 lint assertions pass alone but fail under init.sh.
  // `unset` drops more inherited variables for the tests that depend on their absence.
  const inheritedEnv = { ...process.env };
  delete inheritedEnv.CW_INIT_SH;
  // verify-feature sets HARNESS_CHECK_FULL for its layers (feat-056, =gate since feat-075);
  // inherited, it would make every scoped-check test see a full run when the suite runs inside the gate.
  delete inheritedEnv.HARNESS_CHECK_FULL;
  for (const name of unset) delete inheritedEnv[name];
  const result = spawnSync(process.execPath, [RUNNER, mode, ...args], {
    cwd: root,
    encoding: "utf8",
    // A guard against a hung runner, not a speed limit: with the test files running in parallel
    // (feat-075), a test that chains several npm runs took over 30 s under load on Windows.
    timeout: 120000,
    env: { ...inheritedEnv, ...env },
  });
  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  const exit = result.error ? 1 : (result.status ?? 1);
  return { exit, stdout, stderr, output: `${stdout}${stderr}` };
}

export function cleanup(root) {
  rmSync(root, { recursive: true, force: true });
}

// ---- ensureManifest (mode: "manifest") -------------------------------------

export function baseManifest(overrides = {}) {
  return {
    harness: "fixture",
    version: "0.0.0",
    schemaVersions: { featureList: 1, archRules: 1, trace: 1, manifest: 1 },
    core: [".harness/manifest.json", ".harness/arch-rules.json", "core-file.txt"],
    instance: ["instance-file.txt"],
    templates: [],
    productRoots: [],
    optionalComponents: [],
    customizationPoints: { mustEdit: [], mayEdit: [], mustNotEdit: [] },
    ...overrides,
  };
}

export function manifestFixture(manifest = baseManifest(), { extraTrackedFiles = {}, skipCoreFile = false, skipInstanceFile = false } = {}) {
  const root = fixture();
  write(root, ".harness/manifest.json", `${JSON.stringify(manifest, null, 2)}\n`);
  write(root, ".harness/arch-rules.json", `${JSON.stringify({ rules: [] }, null, 2)}\n`);
  if (!skipCoreFile) write(root, "core-file.txt", "core\n");
  if (!skipInstanceFile) write(root, "instance-file.txt", "instance\n");
  for (const [rel, content] of Object.entries(extraTrackedFiles)) {
    write(root, rel, content);
  }
  spawnSync("git", ["init", "-q"], { cwd: root });
  spawnSync("git", ["add", "-A"], { cwd: root });
  return root;
}

// ---- WIP=1 gate (mode: "arch:wip-contract", function ensureFeatureGraph) --

// Feature declarations (feature_list.json) and mutable state (.harness/state/<id>.json)
// are separate files as of feat-011 (D-017). Fixtures below still pass `state`/
// `evidence` inline on each feature spec for readability — this helper splits
// them into the declaration file plus one shard per feature that declares them,
// so callers don't need to know the on-disk split.
export function splitFeatureFixture(features) {
  const root = fixture();
  const declarations = features.map(({ state, evidence, clarifications, ...decl }) => decl);
  write(root, "feature_list.json", `${JSON.stringify({ features: declarations }, null, 2)}\n`);
  for (const feature of features) {
    if ("state" in feature || "evidence" in feature) {
      write(
        root,
        `.harness/state/${feature.id}.json`,
        `${JSON.stringify({ state: feature.state ?? "planned", evidence: feature.evidence ?? "", ...("clarifications" in feature ? { clarifications: feature.clarifications } : {}) }, null, 2)}\n`,
      );
    }
  }
  return root;
}

export function featureListFixture(features) {
  return splitFeatureFixture(features);
}

// ---- check-arch rule evaluation (mode: "check-arch", function checkArch) --

export function archRulesFixture(rules) {
  const root = fixture();
  write(root, ".harness/arch-rules.json", `${JSON.stringify({ rules }, null, 2)}\n`);
  return root;
}

export const NODE = JSON.stringify(process.execPath);

// ---- check-arch "forbid" rules (feat-041) ----------------------------------

export function forbidRule(overrides = {}) {
  return {
    id: "arch-ban",
    kind: "forbid",
    description: "no legacyCall",
    pattern: "legacyCall\\(",
    paths: ["src/**/*.{js,mjs}"],
    what: "legacyCall is banned",
    why: "it hides errors",
    fix: "call modernCall instead",
    ...overrides,
  };
}

// A git repository with the given rules and files; untracked files are written after `git add`.
export function forbidFixture(rules, files, untracked = {}) {
  const root = archRulesFixture(rules);
  for (const [rel, content] of Object.entries(files)) write(root, rel, content);
  spawnSync("git", ["init", "-q"], { cwd: root });
  spawnSync("git", ["add", "."], { cwd: root });
  for (const [rel, content] of Object.entries(untracked)) write(root, rel, content);
  return root;
}

// ---- Worktree lanes (feat-010, D-017) --------------------------------------
// Lane commands (lane-new/list/land/drop) and the lane-aware WIP=1 check
// (ensureLaneWipContract, wired into "arch:wip-contract" and "test") operate
// on real git worktrees — these tests exercise real `git` against throwaway
// repos rather than mocking git, matching the technique the manifest tests
// above already use for a different subsystem.

export function gitFeatureFixture(features) {
  const root = splitFeatureFixture(features);
  spawnSync("git", ["init", "-q"], { cwd: root });
  spawnSync("git", ["config", "user.email", "test@example.com"], { cwd: root });
  spawnSync("git", ["config", "user.name", "Test"], { cwd: root });
  spawnSync("git", ["add", "-A"], { cwd: root });
  spawnSync("git", ["commit", "-q", "-m", "init"], { cwd: root });
  return root;
}

export function laneWorktreePathFor(root, featureId) {
  const resolvedRoot = path.resolve(root);
  return path.join(path.dirname(resolvedRoot), `${path.basename(resolvedRoot)}-lane-${featureId}`);
}

// Sibling worktrees live outside `root`, so cleanup removes both explicitly
// rather than relying on a single recursive delete of the fixture root.
export function cleanupLane(root, ...worktreePaths) {
  for (const worktreePath of worktreePaths) {
    rmSync(worktreePath, { recursive: true, force: true });
  }
  cleanup(root);
}

// ---- verify-feature writes only the shard (feat-011, D-017) --------------

// Since feat-066 the gate needs a settled review written outside the author's context. These
// tests are about the rest of the gate, so their feature is reviewed: a settled review is written
// (as an uncommitted bookkeeping file) unless the test wrote its own.
export function verifyReviewed(root, args) {
  const review = path.join(root, ".harness", "reviews", `${args[0]}.md`);
  if (!existsSync(review)) write(root, `.harness/reviews/${args[0]}.md`, "Reviewer: subagent\n\n## Findings\n\nnone\n");
  return run(root, "verify-feature", args);
}

// ---- feat-030 (D-041): evidence is bound to committed code ----------------

export function evidenceFeature(overrides = {}) {
  return {
    id: "feat-001",
    name: "One",
    behavior: "b",
    verification: "v",
    dependencies: [],
    layers: [{ label: "L", cmd: `${NODE} -e "process.exit(0)"`, repair: "r" }],
    ...overrides,
  };
}

export function writeDeclarations(root, features) {
  write(root, "feature_list.json", `${JSON.stringify({ features }, null, 2)}\n`);
}

// ---- Generated progress state and per-session index -------------------------

export function progressFixture(sessions = [], features = [], { generate = true } = {}) {
  const root = fixture();
  write(root, "PROGRESS.md", "# Progress Log\n\n<!-- BEGIN GENERATED PROGRESS -->\n<!-- END GENERATED PROGRESS -->\n");
  write(root, "feature_list.json", `${JSON.stringify({
    features: features.map(({ state, evidence, ...feature }) => feature),
  }, null, 2)}\n`);
  for (const feature of features) {
    if ("state" in feature || "evidence" in feature) {
      write(root, `.harness/state/${feature.id}.json`, `${JSON.stringify({
        state: feature.state ?? "planned",
        evidence: feature.evidence ?? "",
      }, null, 2)}\n`);
    }
  }
  for (const session of sessions) {
    const number = String(session.number).padStart(3, "0");
    const date = session.date ?? "2026-10-01";
    const heading = session.heading ?? `### Session ${number} — ${date} — Session ${number}`;
    write(root, `progress/${number}-${date}.md`, `${heading}\n\n- Session notes.\n`);
  }
  if (generate) {
    const result = run(root, "progress-update");
    assert.equal(result.exit, 0, result.output);
  }
  return root;
}

// ---- feat-036 (D-047): session notes start from a generated skeleton ------

export const todayLocal = () => {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

// ---- feat-055 (D-065): pull requests carry evidence for the commit they merge ----

export function git(root, ...args) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return (result.stdout ?? "").trim();
}

export function commitAll(root, message) {
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", message);
  return git(root, "rev-parse", "--short", "HEAD");
}

export function markPassing(root, featureId, commit, { bound = true } = {}) {
  const evidence = JSON.stringify({ summary: "All verification layers passed", commit, bound, checksHash: "x", layers: [] });
  write(root, `.harness/state/${featureId}.json`, `${JSON.stringify({ state: "passing", evidence }, null, 2)}\n`);
}

// ---- feat-056 (D-066): checks scoped to what the change touched ----------------

export const SCOPE_STEPS = ["lint", "typecheck", "test", "build"];

// A git repository on master whose check-full chains four steps that each print RAN-<step>,
// and a branch `work` to change things on.
export function scopeFixture({ failingLint = false } = {}) {
  const root = featureListFixture([{ id: "feat-001", name: "One", behavior: "b", verification: "v", dependencies: [], layers: [{ label: "L3", cmd: "npm run check", repair: "r" }], state: "active" }]);
  const runner = RUNNER.replace(/\\/g, "/");
  const scripts = { check: `node "${runner}" check`, "check-full": SCOPE_STEPS.map((step) => `npm run ${step}`).join(" && ") };
  for (const step of SCOPE_STEPS) scripts[step] = `node say.js ${step}`;
  // A script file, not an unquoted node -e one-liner: sh rejects its parentheses (arch-009).
  if (failingLint) scripts.lint = "node say.js lint && node fail.js";
  write(root, "package.json", `${JSON.stringify({ name: "x", private: true, scripts }, null, 2)}\n`);
  write(root, "say.js", "console.log('RAN-' + process.argv[2]);\n");
  write(root, "fail.js", "process.exit(3);\n");
  write(root, "README.md", "# X\n");
  write(root, "src/app.js", "1\n");
  git(root, "init", "-q", "-b", "master");
  git(root, "config", "user.email", "test@example.com");
  git(root, "config", "user.name", "Test");
  commitAll(root, "base");
  git(root, "checkout", "-q", "-b", "work");
  return root;
}

export function ran(output) {
  return SCOPE_STEPS.filter((step) => output.includes(`RAN-${step}`));
}

// ---- feat-065 (D-074): configurable autonomy policy and npm run pr --------------------

// A stand-in for the GitHub CLI: logs each call (with the PR body) and answers like gh.
export const GH_STUB = `import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
const entry = { args };
const bodyIndex = args.indexOf("--body-file");
if (bodyIndex !== -1) entry.body = readFileSync(args[bodyIndex + 1], "utf8");
appendFileSync(process.env.GH_LOG, JSON.stringify(entry) + "\\n");
if (args[0] === "pr" && args[1] === "list") {
  process.stdout.write(existsSync(process.env.GH_STATE) ? "[" + readFileSync(process.env.GH_STATE, "utf8") + "]" : "[]"); process.exit(0);
}
if (args[0] === "pr" && args[1] === "create") {
  writeFileSync(process.env.GH_STATE, JSON.stringify({ number: 7, url: "https://example.test/pull/7", state: "OPEN" }));
  process.stdout.write("https://example.test/pull/7\\n"); process.exit(0);
}
if (args[0] === "pr" && args[1] === "merge") {
  const code = Number(process.env.GH_MERGE_EXIT || 0);
  if (code !== 0) process.stderr.write("auto-merge is not allowed for this repository");
  process.exit(code);
}
process.exit(2);
`;

// A repository on feat/x with a bare origin (master pushed), a session note, a stub gh.
export function prFixture({ merge = "auto", next = "next-feature" } = {}) {
  const root = progressFixture([], []);
  const remote = `${root}-origin.git`;
  spawnSync("git", ["init", "-q", "--bare", remote]);
  git(root, "init", "-q", "-b", "master");
  git(root, "config", "user.email", "test@example.com");
  git(root, "config", "user.name", "Test");
  git(root, "remote", "add", "origin", remote);
  write(root, ".harness/autonomy.json", `${JSON.stringify({ merge, continue: next, stopFor: ["spend", "redeclare", "gate-fails-twice", "ci-fails-twice", "destructive"] })}\n`);
  commitAll(root, "base");
  git(root, "push", "-q", "origin", "master");
  git(root, "checkout", "-q", "-b", "feat/x");
  write(root, "progress/001-2026-12-01.md", "### Session 001 — 2026-12-01 — Ship the thing (feat-001)\n\n- Goal: ship it\n- Completed: it shipped\n");
  commitAll(root, "work");
  write(root, "gh-stub.mjs", GH_STUB);
  const env = { GH_BIN: path.join(root, "gh-stub.mjs"), GH_LOG: path.join(root, "gh.log"), GH_STATE: path.join(root, "gh-state.json") };
  const calls = () => (existsSync(env.GH_LOG) ? readFileSync(env.GH_LOG, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);
  return { root, remote, env, calls, done: () => { cleanup(root); rmSync(remote, { recursive: true, force: true }); } };
}

// ---- feat-066 (D-075): an independent review in a fresh context is part of the gate ----

export const SETTLED_REVIEW = "Reviewer: subagent\n\n## Findings\n\nnone\n";

// ---- feat-067: one session per feature ---------------------------------------------------

export const PLAN = (states) => Object.entries(states).map(([id, [state, dependencies = []]]) => ({ id, name: `Name ${id}`, behavior: "b", verification: "v", dependencies, layers: [], state }));
