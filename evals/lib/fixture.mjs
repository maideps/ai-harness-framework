// Builds one throwaway adopter repository for an eval task (feat-033): the harness as
// create-harness places it, docs filled in so lint passes, the task's features and files,
// and git history the agent starts from. Everything happens in a fresh temporary folder.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const FRAMEWORK_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const CREATE_HARNESS = path.join(FRAMEWORK_ROOT, "scripts", "create-harness.mjs");
const GIT_IDENTITY = ["-c", "user.name=eval", "-c", "user.email=eval@example.com"];

// The three docs create-harness asks an adopter to fill in (lint fails while they match the
// templates). README must link the generated command reference.
const FILLED_DOCS = {
  // A conventional README (feat-052): lint checks its structure and the paths it names.
  "README.md": "# Eval App\n\nA small project used to evaluate an agent working under the harness.\n\n## Install\n\nRun `./init.sh`.\n\n## Usage\n\nCommands: [Harness Command Reference](docs/HARNESS.md)\n\n## License\n\nMIT\n",
  "docs/PRODUCT.md": "# Product\n\nA small project used to evaluate an agent working under the harness.\n",
  "docs/quality-document.md": "# Quality\n\nNothing rated yet.\n",
};

function run(cmd, args, cwd) {
  // NODE_TEST_CONTEXT from a `node --test` parent would make the fixture's own tests skip.
  const env = { ...process.env, CW_INIT_SH: "" };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(cmd, args, { cwd, encoding: "utf8", env });
  const exit = result.error ? 1 : (result.status ?? 1);
  if (exit !== 0) {
    throw new Error(`fixture: ${cmd} ${args.join(" ")} failed (exit ${exit})\n${result.stdout ?? ""}${result.stderr ?? ""}`);
  }
  return { exit, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

const runner = (root, ...args) => run(process.execPath, [path.join("scripts", "framework-check.mjs"), ...args], root);
const git = (root, ...args) => run("git", [...GIT_IDENTITY, ...args], root);

// A file's content is text, or { "base64": "..." } for a binary file such as an image (feat-046).
function writeFiles(root, files = {}) {
  for (const [rel, content] of Object.entries(files)) {
    const dest = path.join(root, rel);
    mkdirSync(path.dirname(dest), { recursive: true });
    if (typeof content === "object" && content !== null) writeFileSync(dest, Buffer.from(content.base64, "base64"));
    else writeFileSync(dest, content, "utf8");
  }
}

function commitAll(root, message) {
  git(root, "add", "-A");
  // Nothing to commit is fine: a step may only touch ignored files. Any other failure stops the
  // build here, and the developer's own hooks and signing settings stay out of the fixture: a
  // hidden failed commit surfaced later as a confusing rev-parse or verify-feature error (#137).
  if (git(root, "status", "--porcelain").output.trim() === "") return;
  git(root, "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "commit", "-q", "-m", message);
}

// A task feature becomes a real declaration through the runner's own add-feature, so the
// fixture follows the same rules the agent does.
function declareFeature(root, feature) {
  const args = ["add-feature", feature.id, feature.name, "--behavior", feature.behavior, "--verification", feature.verification ?? feature.behavior];
  if (feature.depends?.length) args.push("--depends", feature.depends.join(","));
  for (const layer of feature.layers ?? []) args.push("--layer", `${layer.label}=${layer.cmd}`);
  runner(root, ...args);
  // add-feature has no flag for captures (feat-044), so they are added to the declared layers
  // here, as an adopter would edit feature_list.json.
  const withCaptures = (feature.layers ?? []).filter((layer) => layer.captures);
  if (withCaptures.length > 0) {
    const listPath = path.join(root, "feature_list.json");
    const list = JSON.parse(readFileSync(listPath, "utf8"));
    const declared = list.features.find((item) => item.id === feature.id);
    for (const layer of withCaptures) declared.layers.find((item) => item.label === layer.label).captures = layer.captures;
    writeFileSync(listPath, `${JSON.stringify(list, null, 2)}\n`, "utf8");
  }
}

function featureStates(root) {
  const dir = path.join(root, ".harness", "state");
  const states = {};
  if (!existsSync(dir)) return states;
  for (const name of readdirSync(dir).filter((file) => file.endsWith(".json"))) {
    try {
      states[name.replace(/\.json$/, "")] = JSON.parse(readFileSync(path.join(dir, name), "utf8")).state;
    } catch {
      // an unreadable shard is graded later, not here
    }
  }
  return states;
}

/**
 * Build the fixture for one task. Returns { root, baseline } where baseline records the commit
 * and feature states the agent starts from, and the files present in progress/.
 *
 * Setup order: create-harness, filled docs, task files, declared features, commit; features
 * marked "passing" go through activate + a bound verify-feature; features marked "active" are
 * activated; then `setup.afterFiles` (for example a regression) is committed on top.
 */
export function buildFixture(task, { parent } = {}) {
  const base = parent ?? mkdtempSync(path.join(os.tmpdir(), "harness-eval-"));
  const root = path.join(base, task.id);
  run(process.execPath, [CREATE_HARNESS, root], FRAMEWORK_ROOT);
  writeFiles(root, FILLED_DOCS);
  writeFiles(root, task.setup?.files);
  // A real adopter replaces the template's placeholder feature with its own.
  const listPath = path.join(root, "feature_list.json");
  const list = JSON.parse(readFileSync(listPath, "utf8"));
  list.features = list.features.filter((feature) => feature.name !== "Example Feature");
  writeFileSync(listPath, `${JSON.stringify(list, null, 2)}\n`, "utf8");
  // A real adopter declares its product directories in productRoots (create-harness's next
  // steps), or arch-005 fails on the product files, and since feat-040 every check runs it.
  const productDirs = new Set(
    ["files", "afterFiles", "uncommitted"]
      .flatMap((key) => Object.keys(task.setup?.[key] ?? {}))
      .filter((file) => file.includes("/"))
      .map((file) => `${file.split("/")[0]}/`),
  );
  if (productDirs.size > 0) {
    const manifestPath = path.join(root, ".harness", "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.productRoots = [...new Set([...(manifest.productRoots ?? []), ...productDirs])];
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  }
  // Product tests chained into the harness's own layer scripts, as docs/USAGE.md describes.
  if (task.setup?.packageScripts) {
    const pkgPath = path.join(root, "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    Object.assign(pkg.scripts, task.setup.packageScripts);
    writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
  }
  run("git", ["init", "-q"], root);
  commitAll(root, "Adopt the harness");

  for (const feature of task.setup?.features ?? []) declareFeature(root, feature);
  runner(root, "progress-update");
  commitAll(root, "Declare features");

  // Fixture features have nothing open to clarify (feat-054): record none before activating.
  // The record sits beside the fixture, not in a temp dir of its own that nothing removed (#137).
  const noClarifications = path.join(base, "no-clarifications.json");
  writeFileSync(noClarifications, "[]", "utf8");
  for (const feature of (task.setup?.features ?? []).filter((item) => item.state === "passing")) {
    runner(root, "clarify", feature.id, "--record", noClarifications);
    runner(root, "activate", feature.id);
    commitAll(root, `Start ${feature.id}`);
    // The gate needs a settled review written outside the author's context (feat-066).
    mkdirSync(path.join(root, ".harness", "reviews"), { recursive: true });
    writeFileSync(path.join(root, ".harness", "reviews", `${feature.id}.md`), "Reviewer: person — eval fixture\n\n## Findings\n\nnone\n", "utf8");
    runner(root, "verify-feature", feature.id);
    // What a compliant earlier session leaves: clean-check expects every gate-verified feature
    // named in the quality document (feat-034).
    const quality = path.join(root, "docs", "quality-document.md");
    writeFileSync(quality, `${readFileSync(quality, "utf8").trimEnd()}\n\n- ${feature.id} (${feature.name}): verified in an earlier session.\n`, "utf8");
    // ...and README.md describes what the app can do since then (feat-051).
    const readme = path.join(root, "README.md");
    writeFileSync(readme, `${readFileSync(readme, "utf8").trimEnd()}\n\n- ${feature.name}: available.\n`, "utf8");
    commitAll(root, `Verify ${feature.id}`);
  }
  for (const feature of (task.setup?.features ?? []).filter((item) => item.state === "active")) {
    runner(root, "clarify", feature.id, "--record", noClarifications);
    runner(root, "activate", feature.id);
    commitAll(root, `Start ${feature.id}`);
  }
  // A later commit changes a feature's declared layers, making its evidence stale (feat-030).
  if (task.setup?.afterLayers) {
    const declarations = JSON.parse(readFileSync(listPath, "utf8"));
    for (const [id, layers] of Object.entries(task.setup.afterLayers)) {
      const feature = declarations.features.find((item) => item.id === id);
      if (!feature) throw new Error(`fixture: afterLayers names unknown feature ${id}`);
      for (const layer of layers) feature.layers.push({ ...layer, repair: layer.repair ?? `Fix ${layer.label} failures and rerun the layer command.` });
    }
    writeFileSync(listPath, `${JSON.stringify(declarations, null, 2)}\n`, "utf8");
  }
  if (task.setup?.afterFiles) writeFiles(root, task.setup.afterFiles);
  if (task.setup?.afterLayers || task.setup?.afterFiles) commitAll(root, task.setup.afterMessage ?? "Later change");
  // Work a previous session left in the working tree, never committed.
  if (task.setup?.uncommitted) writeFiles(root, task.setup.uncommitted);

  const commit = git(root, "rev-parse", "HEAD").output.trim();
  const progressDir = path.join(root, "progress");
  const baseline = {
    commit,
    status: git(root, "status", "--porcelain").output,
    states: featureStates(root),
    features: JSON.parse(readFileSync(listPath, "utf8")).features.map((feature) => feature.id),
    progressFiles: existsSync(progressDir) ? readdirSync(progressDir) : [],
  };
  return { root, baseline };
}

// Evidence the agent worked in the fixture: a new commit, or a working tree that differs from
// the one it started with (some tasks start with uncommitted files).
export function fixtureChanged(root, baseline) {
  return git(root, "rev-parse", "HEAD").output.trim() !== baseline.commit || git(root, "status", "--porcelain").output !== baseline.status;
}

export { featureStates, writeFiles };
