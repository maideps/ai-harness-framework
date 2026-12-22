#!/usr/bin/env node

// harness-upgrade — applies a harness upgrade to an adopter repository
// (feat-006, D-010 upgrade contract):
//   - mustNotEdit CORE surfaces are overwritten (they deliver the fixes)
//   - every surface an adopter may own is never overwritten (customizations survive)
//
//   node scripts/harness-upgrade.mjs <adopter-dir>

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { HARNESS_ROOT, optionalComponentFor } from "./create-harness.mjs";
import { createBackup } from "./harness-backup.mjs";
import { skillNames } from "./harness-report.mjs";
import { applySkillWrappers, planSkillWrappers } from "./skill-wrappers.mjs";

// Surfaces that ship as-is and must not be edited by adopters — the only
// surfaces an upgrade overwrites. Everything else is adopter-owned (D-010).
export const MUST_NOT_EDIT_SURFACES = [
  "AGENTS.md",
  "CLAUDE.md",
  "codex.md",
  "GEMINI.md",
  "scripts/",
  ".harness/selftest/",
];

// The manifest's classification belongs to the framework (customizationPoints.mustNotEdit);
// the adopter's productRoots and any keys of its own (such as featureIdPattern) stay (feat-019).
// frameworkRepository is deliberately not listed: it marks the framework's own repository, and
// carried into an adopter it would run the harness's self-tests on every check (feat-029).
const FRAMEWORK_MANIFEST_KEYS = [
  "harness",
  "version",
  "schemaVersions",
  "core",
  "shippedSkills",
  "instance",
  "templates",
  "optionalComponents",
  "customizationPoints",
];

// The self-tests older harnesses shipped in tests/, by name. While tests/ was a mustNotEdit
// CORE surface every upgrade overwrote these files, so a file with one of these names there is
// the harness's own, whatever release it came from. Matching content would recognise only the
// latest release and strand older adopters' copies as failing product tests (#66).
const LEGACY_SELF_TEST_NAMES = [
  "adoption-matrix.test.mjs",
  "agent-guidance.test.mjs",
  "create-harness.test.mjs",
  "framework-check.test.mjs",
  "harness-audit.test.mjs",
  "harness-backup.test.mjs",
  "harness-docs.test.mjs",
  "harness-upgrade.test.mjs",
  "quality-gates.test.mjs",
  "report.test.mjs",
  "stack-detect.test.mjs",
];

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

// What copying src over dest would do: "add" (dest absent), "update" (content differs) or
// "same". Line endings are ignored, so a CRLF checkout of an unchanged file reads as "same".
function fileAction(src, dest) {
  if (!existsSync(dest)) return "add";
  const normalize = (file) => readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  return normalize(src) === normalize(dest) ? "same" : "update";
}

// Every file a recursive copy of src into dest would write, as { rel, src, dest, action }.
// Files the adopter keeps (`keep` templates that already exist) are left out (feat-032), and so
// are files `skipMissing` names that the adopter does not have yet (#125).
function planCopy(src, dest, rel, { keepExisting = () => false, skipMissing = () => false } = {}, plan = []) {
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    const relPath = `${rel}/${entry.name}`;
    if (entry.isDirectory()) {
      planCopy(srcPath, destPath, relPath, { keepExisting, skipMissing }, plan);
    } else if (existsSync(destPath) ? !keepExisting(destPath) : !skipMissing(relPath)) {
      plan.push({ rel: relPath, src: srcPath, dest: destPath, action: fileAction(srcPath, destPath) });
    }
  }
  return plan;
}

// Templates are framework skeletons and follow the framework, except those the manifest marks
// `keep` (the sprint contract, rubric and checklist), which adopters customise in place.
function planTemplates(root, plan) {
  const manifest = readJson(path.join(HARNESS_ROOT, ".harness", "manifest.json")) ?? {};
  const kept = new Set(
    (manifest.templates ?? [])
      .filter((entry) => entry && typeof entry === "object" && entry.keep)
      .map((entry) => path.resolve(root, entry.from)),
  );
  planCopy(path.join(HARNESS_ROOT, "templates"), path.join(root, "templates"), "templates", {
    keepExisting: (destPath) => kept.has(path.resolve(destPath)),
  }, plan);
  return [...kept].map((file) => path.relative(root, file).split(path.sep).join("/"));
}

// Instance files a newer harness declares (for example .gitattributes) are created from their
// templates when missing, as create-harness would; existing files are never touched, and
// optional components (such as repositories/example) are not instance surfaces, so they are
// never recreated. From then on the files are the adopter's.
// Only files new since the adopter's manifest count: one its manifest already declared (in
// `instance` or as a template target) and that is missing was deleted on purpose, so it stays
// deleted. LICENSE is never created: the framework's MIT license is not the adopter's (#111).
// Older harnesses wrote these instance files as empty placeholders. A file that still holds
// exactly the placeholder was never customised, so it counts as missing (feat-031, D-042).
export const PLACEHOLDER_INSTANCE_FILES = { ".claude/settings.json": "{}" };

function isPlaceholder(rel, dest) {
  if (!(rel in PLACEHOLDER_INSTANCE_FILES)) return false;
  try {
    return readFileSync(dest, "utf8").trim() === PLACEHOLDER_INSTANCE_FILES[rel];
  } catch {
    return false;
  }
}

function createMissingInstanceFiles(root, adopterManifest, { dryRun = false } = {}) {
  const manifest = readJson(path.join(HARNESS_ROOT, ".harness", "manifest.json")) ?? {};
  const instance = new Set(manifest.instance ?? []);
  const declared = new Set([
    ...(adopterManifest?.instance ?? []),
    ...(adopterManifest?.templates ?? []).map((entry) => entry?.to),
  ]);
  const created = [];
  for (const entry of manifest.templates ?? []) {
    if (!entry || typeof entry !== "object" || !entry.to || !instance.has(entry.to)) continue;
    const src = path.join(HARNESS_ROOT, entry.from);
    const dest = path.join(root, entry.to);
    if ((existsSync(dest) && !isPlaceholder(entry.to, dest)) || !existsSync(src)) continue;
    if (!existsSync(dest) && (entry.to === "LICENSE" || declared.has(entry.to))) continue;
    if (!dryRun) {
      mkdirSync(path.dirname(dest), { recursive: true });
      copyFileSync(src, dest);
    }
    created.push(entry.to);
  }
  return created;
}

// .harness/trails/ is declared INSTANCE but, unlike .harness/traces/, ships with no .gitkeep
// of its own (it only gains files once `npm run vcr` runs). Git does not track empty
// directories, so an adopter who committed before this fixed earlier has a trails/ directory
// that exists locally but vanishes on a fresh clone, failing check-arch there. Backfill it
// exactly once, the same way create-harness does for a brand-new adopter. .harness/reviews/
// (feat-066) is the same kind of folder and gets the same backfill.
const GITKEEP_FOLDERS = ["trails", "reviews"];

function ensureGitkeep(root, folder, { dryRun = false } = {}) {
  const dir = path.join(root, ".harness", folder);
  const gitkeep = path.join(dir, ".gitkeep");
  if (existsSync(gitkeep)) return false;
  const hasOtherFiles = existsSync(dir) && readdirSync(dir).length > 0;
  if (hasOtherFiles) return false;
  if (!dryRun) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(gitkeep, "", "utf8");
  }
  return true;
}

// The instance list is the framework's, but an adopter may have added its own files to it
// (SECURITY.md in ai-agentops). Replacing the list dropped them and check-arch then failed on an
// unclassified file, so an entry the framework does not classify and that still exists moves to
// productRoots, which upgrades never touch (feat-074, D-079).
function upgradeManifest(root, { dryRun = false } = {}) {
  const file = path.join(root, ".harness", "manifest.json");
  const theirs = readJson(file);
  const ours = readJson(path.join(HARNESS_ROOT, ".harness", "manifest.json"));
  if (!theirs || !ours) return { changed: false, kept: [] };
  const merged = { ...theirs };
  for (const key of FRAMEWORK_MANIFEST_KEYS) {
    if (key in ours) merged[key] = ours[key];
  }
  const productRoots = new Set(Array.isArray(merged.productRoots) ? merged.productRoots : []);
  productRoots.add("tests/");
  // An entry is covered when a list names it, or names a folder (ending in /) that holds it.
  const covers = (list, entry) => list.some((item) => typeof item === "string" && (item === entry || (item.endsWith("/") && entry.startsWith(item))));
  const classified = [...(ours.core ?? []), ...(ours.instance ?? []), ...(ours.templates ?? []).map((entry) => entry?.to)];
  const kept = (Array.isArray(theirs.instance) ? theirs.instance : [])
    .filter((entry) => typeof entry === "string" && !covers(classified, entry) && !covers([...productRoots], entry) && existsSync(path.join(root, entry)));
  for (const entry of kept) productRoots.add(entry);
  merged.productRoots = [...productRoots];
  const text = `${JSON.stringify(merged, null, 2)}\n`;
  if (text === readFileSync(file, "utf8")) return { changed: false, kept };
  if (!dryRun) writeFileSync(file, text, "utf8");
  return { changed: true, kept };
}

// Older harnesses shipped their self-tests in tests/. Only migrate names that
// the old CORE surface supplied; leave adopter tests in that tree.
export function planLegacySelfTests(root, shippedNames = LEGACY_SELF_TEST_NAMES) {
  const manifest = readJson(path.join(root, ".harness", "manifest.json"));
  if (!manifest?.core?.includes("tests/")) return [];
  const testDir = path.join(root, "tests");
  if (!existsSync(testDir)) return [];
  return readdirSync(testDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && shippedNames.includes(entry.name))
    .map((entry) => ({
      from: `tests/${entry.name}`,
      to: `.harness/selftest/${entry.name.replace(/\.test\.mjs$/, ".selftest.mjs")}`,
    }));
}

export function migrateLegacySelfTests(root, files) {
  for (const { from, to } of files) {
    const source = path.join(root, from);
    const destination = path.join(root, to);
    mkdirSync(path.dirname(destination), { recursive: true });
    if (existsSync(destination)) rmSync(source);
    else renameSync(source, destination);
  }
}

// npm and create-harness both accept a UTF-8 BOM in an existing package.json.
function readPackageScripts(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")).scripts ?? {};
  } catch {
    return null;
  }
}

// Harness commands (`node scripts/...`) the adopter's package.json does not define yet.
// Only missing names count: adopters legitimately extend commands such as lint.
export function missingHarnessScripts(root, harnessRoot = HARNESS_ROOT) {
  const ours = readPackageScripts(path.join(harnessRoot, "package.json")) ?? {};
  const theirs = readPackageScripts(path.join(root, "package.json"));
  if (!theirs) return [];
  // check-full is an npm chain, not a node command, but `npm run check` needs it (feat-056).
  return Object.entries(ours)
    .filter(([name, command]) => (/^node scripts\//.test(command) || name === "check-full") && !(name in theirs))
    .map(([name, command]) => ({ name, command }));
}

// Make targets the adopter's Makefile lacks, each with the framework's block (its ## help lines,
// the target and the recipe) to paste: the Makefile is adopter-owned, and npm run check
// requires every harness target (feat-019).
export function missingMakeTargets(root, harnessRoot = HARNESS_ROOT) {
  const read = (file) => {
    try {
      return readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    } catch {
      return null;
    }
  };
  const ours = read(path.join(harnessRoot, "Makefile"));
  const theirs = read(path.join(root, "Makefile"));
  if (!ours || theirs === null) return [];
  // Every target of a rule line, multi-target (`lint test:`) and double-colon ones included, so a
  // target the adopter has is never appended again now that --apply-scripts writes these (feat-074).
  // `X := y` and `X ::= y` are assignments, not rules.
  const rules = theirs.replace(/\\\n[ \t]*/g, " ");
  const defined = new Set([...rules.matchAll(/^ *([^ \t#:=\r\n][^#:=\r\n]*?):{1,2}(?![:=])/gm)].flatMap((match) => match[1].trim().split(/[ \t]+/)));
  const lines = ours.split("\n");
  const missing = [];
  lines.forEach((line, index) => {
    const target = /^([A-Za-z][\w-]*):/.exec(line)?.[1];
    if (!target || defined.has(target)) return;
    let start = index;
    while (start > 0 && lines[start - 1].startsWith("##")) start -= 1;
    let end = index + 1;
    while (end < lines.length && lines[end].startsWith("\t")) end += 1;
    missing.push({ target, block: lines.slice(start, end).join("\n") });
  });
  return missing;
}

// ---- Adding the missing commands with --apply-scripts or --scripts-only -----------------
// Pasting ten scripts and eleven make targets by hand is what an upgrade asked of ai-agentops.
// When asked, the upgrade adds them itself: new names only, nothing existing is changed.

// package.json with the scripts added after the adopter's own (a `scripts` object created when
// there is none). Full upgrades keep their original round-trip check. Commands alone can
// also use the compact representation without introducing indentation or a final newline.
function addHarnessScriptsText(text, missing, allowCompact) {
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  text = text.slice(bom.length);
  const eol = /\r?\n/.exec(text)?.[0] ?? "\n";
  const compact = allowCompact && !text.trimEnd().includes("\n");
  const indent = compact ? 0 : /^([ \t]+)"/m.exec(text)?.[1] ?? "  ";
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  const print = (value) => `${JSON.stringify(value, null, indent)}${text.endsWith("\n") ? "\n" : ""}`.replace(/\n/g, eol);
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const roundTrips = print(data) === text;
  if (!roundTrips && !compact) return null;
  const hasScripts = "scripts" in data;
  data.scripts ??= {};
  if (typeof data.scripts !== "object" || Array.isArray(data.scripts)) return null;
  const needsComma = Object.keys(hasScripts ? data.scripts : data).length > 0;
  for (const { name, command } of missing) data.scripts[name] ??= command;
  if (roundTrips) return bom + print(data);

  // Single-line JSON can have spaces around its separators. Insert before the closing
  // brace of the flat scripts map, then verify the result against the intended object.
  const map = /"scripts"\s*:\s*\{(?:[^"{}]|"(?:[^"\\]|\\.)*")*\}/.exec(text);
  if (hasScripts && !map) return null;
  const end = hasScripts ? map.index + map[0].length - 1 : text.lastIndexOf("}");
  const entries = JSON.stringify(Object.fromEntries(missing.map(({ name, command }) => [name, command])));
  const insert = hasScripts ? entries.slice(1, -1) : `"scripts":${entries}`;
  const edited = text.slice(0, end) + (needsComma ? "," : "") + insert + text.slice(end);
  try {
    return JSON.stringify(JSON.parse(edited)) === JSON.stringify(data) ? bom + edited : null;
  } catch {
    return null;
  }
}

// The Makefile with each missing block appended and its target added to the first .PHONY rule,
// after its last continuation line. The adopter's text is otherwise kept byte for byte; the new
// lines take its first line ending.
function addMakeTargetsText(text, missing) {
  const eol = /\r?\n/.exec(text)?.[0] ?? "\n";
  let out = text;
  const phony = /^\.PHONY:(?:[^\r\n]*\\\r?\n)*[^\r\n]*/m.exec(out);
  if (phony) {
    const listed = new Set(phony[0].slice(".PHONY:".length).replace(/\\\r?\n/g, " ").trim().split(/\s+/));
    const names = missing.map(({ target }) => target).filter((target) => !listed.has(target));
    const end = phony.index + phony[0].length;
    if (names.length > 0) out = `${out.slice(0, end).replace(/[ \t]+$/, "")} ${names.join(" ")}${out.slice(end)}`;
  }
  if (out.length > 0 && !out.endsWith("\n")) out += eol;
  return `${out}${eol}${missing.map(({ block }) => block).join("\n\n").replace(/\n/g, eol)}${eol}`;
}

// A Makefile that includes other files may define targets this upgrade cannot see, and an
// appended block would override them, so its targets are printed, never added (feat-074).
const includesOtherFiles = (text) => /^ *-?s?include[ \t]/m.test(text);

// Since feat-040 the full check runs the architecture rules right after lint. package.json and
// the Makefile are adopter-owned, so an existing adopter's check keeps its old chain: report
// each one that does not run check-arch, with the change to make, and never edit either file.
// A Makefile check that delegates to `npm run check` is judged through package.json.
export function checkChainsWithoutArch(root) {
  const read = (file) => {
    try {
      return readFileSync(path.join(root, file), "utf8").replace(/\r\n/g, "\n");
    } catch {
      return null;
    }
  };
  const lacking = [];
  let check;
  try {
    const scripts = JSON.parse(read("package.json") ?? "null")?.scripts;
    // Since feat-056 the chain lives in check-full; check is then the scoping runner mode.
    check = typeof scripts?.["check-full"] === "string" ? scripts["check-full"] : scripts?.check;
  } catch {
    check = undefined;
  }
  if (typeof check === "string" && !/\bcheck-arch\b/.test(check)) {
    lacking.push({ surface: "package.json", fix: 'add "npm run check-arch" to the "check-full" (or older "check") script, right after "npm run lint"' });
  }
  const lines = (read("Makefile") ?? "").split("\n");
  const fullStart = lines.findIndex((line) => /^check-full:/.test(line));
  const start = fullStart !== -1 ? fullStart : lines.findIndex((line) => /^check:/.test(line));
  if (start !== -1) {
    let end = start + 1;
    while (end < lines.length && lines[end].startsWith("\t")) end += 1;
    const block = lines.slice(start, end).join("\n");
    if (!/\bcheck-arch\b|npm run check\b/.test(block)) {
      lacking.push({ surface: "Makefile", fix: "add check-arch to the check target's prerequisites, right after lint" });
    }
  }
  return lacking;
}

// ---- Moving a shipped check chain to check-full (feat-062, D-071) ---------------------
// Since feat-056 npm run check is the runner's scoping mode and the full chain is check-full.
// package.json is adopter-owned, so an older adopter keeps its unscoped chain. With
// --apply-scripts the upgrade edits it, but only when check is exactly a chain the harness
// shipped: a customised one is reported with the two lines to write by hand.
export const SHIPPED_CHECK_CHAINS = [
  "npm run lint && npm run typecheck && npm run test && npm run build && npm run e2e && npm run verify-all && npm run quality",
  "npm run lint && npm run check-arch && npm run typecheck && npm run test && npm run build && npm run e2e && npm run verify-all && npm run quality",
];
export const RUNNER_CHECK = "node scripts/framework-check.mjs check";

// null when nothing applies; otherwise { kind: "apply" | "manual", chain }.
export function planCheckFullMigration(root) {
  const scripts = readPackageScripts(path.join(root, "package.json"));
  if (!scripts || typeof scripts.check !== "string" || "check-full" in scripts || scripts.check === RUNNER_CHECK) return null;
  return { kind: SHIPPED_CHECK_CHAINS.includes(scripts.check) ? "apply" : "manual", chain: scripts.check };
}

// The edited package.json text, or null when the edit cannot be made exactly.
export function checkFullMigrationText(text, chain) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const index = lines.findIndex((line) => {
    const match = /^(\s*)"check"\s*:\s*("(?:[^"\\]|\\.)*")\s*(,?)\s*$/.exec(line);
    if (!match) return false;
    try {
      return JSON.parse(match[2]) === chain;
    } catch {
      return false;
    }
  });
  if (index === -1) return null;
  const [, indent, , comma] = /^(\s*)"check"\s*:\s*("(?:[^"\\]|\\.)*")\s*(,?)\s*$/.exec(lines[index]);
  lines.splice(index, 1, `${indent}"check": ${JSON.stringify(RUNNER_CHECK)},`, `${indent}"check-full": ${JSON.stringify(chain)}${comma}`);
  const edited = lines.join(eol);
  try {
    const scripts = JSON.parse(edited).scripts ?? {};
    if (scripts.check !== RUNNER_CHECK || scripts["check-full"] !== chain) return null;
  } catch {
    return null;
  }
  return edited;
}

// .gitignore is adopter-owned, so the upgrade never edits it. Since feat-061 new adopters ignore
// .env (lanes copy an ignored .env, feat-057); report an existing adopter whose git does not,
// with the lines to add. Outside a git repository there is nothing to ask.
export const ENV_IGNORE_LINES = [".env", ".env.*", "!.env.example"];

export function envNotIgnored(root) {
  const inRepo = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: root, encoding: "utf8" });
  if (inRepo.error || inRepo.status !== 0) return false;
  const ignored = spawnSync("git", ["check-ignore", "--no-index", "-q", ".env"], { cwd: root });
  return ignored.status !== 0;
}

// The shipped skill packs are CORE ("never modify the shipped skills"), but skills/ also holds
// the adopter's own project skills, so only the folders the manifest names are refreshed
// (feat-026). The list comes from the manifest because, run from inside an adopter, the harness
// root's skills/ folder holds that adopter's project skills too.
function shippedSkillSurfaces() {
  const manifest = readJson(path.join(HARNESS_ROOT, ".harness", "manifest.json")) ?? {};
  return (manifest.shippedSkills ?? [])
    .filter((name) => existsSync(path.join(HARNESS_ROOT, "skills", name)))
    .map((name) => `skills/${name}/`);
}

// `dryRun` computes the same plan and report without writing anything, backups included
// (feat-032). A real run applies exactly the plan it reports.
// A directory without .harness/manifest.json never adopted the harness (or is a typo): upgrading
// it would fill it with the framework, or overwrite a project's own AGENTS.md, so it is refused (#110).
export function upgrade(root, { dryRun = false, applyScripts = false, scriptsOnly = false } = {}) {
  if (scriptsOnly && applyScripts) throw new Error("--scripts-only and --apply-scripts cannot be combined");
  if (!existsSync(path.join(root, ".harness", "manifest.json"))) {
    const problem = existsSync(root) ? "has no .harness/manifest.json, so it never adopted the harness" : "does not exist";
    throw new Error(`${root} ${problem}. Adopt a project first with: node scripts/create-harness.mjs <dir>`);
  }
  // The adopter's manifest before upgradeManifest refreshes it decides which instance files are
  // new. One that does not parse used to skip the refresh silently while the upgrade reported
  // success, so it is refused before anything is written (#129).
  const adopterManifest = readJson(path.join(root, ".harness", "manifest.json"));
  if (!adopterManifest) {
    throw new Error(`${path.join(root, ".harness", "manifest.json")} is not valid JSON, so its productRoots and declared files cannot be kept. Fix it and rerun; nothing was written`);
  }
  const report = { dryRun, overwritten: [], preserved: [] };
  const addCommands = applyScripts || scriptsOnly;
  const checkFull = scriptsOnly ? null : planCheckFullMigration(root);
  const editsPackageJson = applyScripts && checkFull?.kind === "apply";
  // check-full is the feat-062 migration's whenever that applies: one instruction, not two.
  const scriptCandidates = missingHarnessScripts(root).filter(({ name }) => !(name === "check-full" && checkFull));
  const packageText = existsSync(path.join(root, "package.json")) ? readFileSync(path.join(root, "package.json"), "utf8") : null;
  const scriptsAddable = scriptCandidates.length > 0 && packageText !== null && addHarnessScriptsText(packageText, scriptCandidates, scriptsOnly) !== null;
  const scriptsToAdd = addCommands && scriptsAddable ? scriptCandidates : [];
  const targetCandidates = missingMakeTargets(root);
  const makefileText = existsSync(path.join(root, "Makefile")) ? readFileSync(path.join(root, "Makefile"), "utf8") : "";
  const targetsAddable = targetCandidates.length > 0 && !includesOtherFiles(makefileText);
  const targetsToAdd = addCommands && targetsAddable ? targetCandidates : [];
  const commandFiles = [];
  if (editsPackageJson || scriptsToAdd.length > 0) commandFiles.push("package.json");
  if (targetsToAdd.length > 0) commandFiles.push("Makefile");
  if (scriptsOnly) {
    report.backup = dryRun || commandFiles.length === 0
      ? { skipped: true, reason: dryRun ? "dry run" : "no changes" }
      : createBackup(root, [], HARNESS_ROOT, commandFiles);
  } else {
    upgradeCore(root, adopterManifest, report, commandFiles);
  }
  report.checkFull = checkFull ? { ...checkFull, applied: false } : null;
  if (editsPackageJson && !dryRun) {
    const file = path.join(root, "package.json");
    const edited = checkFullMigrationText(readFileSync(file, "utf8"), checkFull.chain);
    if (edited === null) {
      report.checkFull.kind = "manual";
    } else {
      writeFileSync(file, edited, "utf8");
      report.checkFull.applied = true;
    }
  }
  report.addedScripts = [];
  // Why a listed command or target is not added: the flag was not given, or its file is not one
  // the upgrade can edit safely. The report says which, so its hint is never one that adds nothing.
  report.scriptsAddable = scriptsAddable;
  report.scriptsNotAdded = addCommands && scriptCandidates.length > 0 && !scriptsAddable;
  report.targetsAddable = targetsAddable;
  report.targetsNotAdded = addCommands && targetCandidates.length > 0 && !targetsAddable;
  if (scriptsToAdd.length > 0) {
    const file = path.join(root, "package.json");
    const edited = dryRun ? "" : addHarnessScriptsText(readFileSync(file, "utf8"), scriptsToAdd, scriptsOnly);
    if (edited === null) {
      report.scriptsNotAdded = true;
    } else {
      if (!dryRun) writeFileSync(file, edited, "utf8");
      report.addedScripts = scriptsToAdd;
    }
  }
  report.addedMakeTargets = targetsToAdd;
  if (targetsToAdd.length > 0 && !dryRun) {
    const file = path.join(root, "Makefile");
    writeFileSync(file, addMakeTargetsText(readFileSync(file, "utf8"), targetsToAdd), "utf8");
  }
  // check-full is covered by report.checkFull whenever it applies: one instruction, not two.
  const added = new Set([...report.addedScripts.map(({ name }) => name), ...report.addedMakeTargets.map(({ target }) => `make:${target}`)]);
  report.missingScripts = missingHarnessScripts(root).filter(({ name }) => !(name === "check-full" && report.checkFull) && !added.has(name));
  report.missingMakeTargets = missingMakeTargets(root).filter(({ target }) => !added.has(`make:${target}`));
  if (scriptsOnly) return report;
  report.checkWithoutArch = checkChainsWithoutArch(root);
  report.envNotIgnored = envNotIgnored(root);
  const progressFile = ["PROGRESS.md", "progress.md", "claude-progress.md"]
    .map((name) => path.join(root, name))
    .find(existsSync);
  report.legacyProgress = Boolean(progressFile) && !readFileSync(progressFile, "utf8").includes("<!-- BEGIN GENERATED PROGRESS -->");
  return report;
}

// Keep every full-upgrade side effect behind the same boundary.
function upgradeCore(root, adopterManifest, report, commandFiles) {
  const { dryRun } = report;
  const skills = shippedSkillSurfaces();
  report.migrated = planLegacySelfTests(root);
  // Run from an adopter that activated an optional component (its self-tests, the adoption
  // matrix), scripts/ holds that component's files (scripts/verify-all). They reach only targets
  // that already have them, as copyCore keeps them out of a new adopter (D-063, #125).
  const ours = readJson(path.join(HARNESS_ROOT, ".harness", "manifest.json")) ?? {};
  const inactiveOptional = (rel) => optionalComponentFor(ours, rel) !== null;
  const plan = [];
  for (const surface of [...MUST_NOT_EDIT_SURFACES, ...skills]) {
    const src = path.join(HARNESS_ROOT, surface);
    if (!existsSync(src)) continue;
    const rel = surface.replace(/\/$/, "");
    const dest = path.join(root, rel);
    if (surface.endsWith("/")) {
      planCopy(src, dest, rel, { skipMissing: inactiveOptional }, plan);
    } else {
      plan.push({ rel, src, dest, action: fileAction(src, dest) });
    }
    report.overwritten.push(surface);
  }
  const keptTemplates = planTemplates(root, plan);
  report.overwritten.push("templates/ (framework skeletons)");
  report.files = {
    added: plan.filter((item) => item.action === "add").map((item) => item.rel),
    updated: plan.filter((item) => item.action === "update").map((item) => item.rel),
    unchanged: plan.filter((item) => item.action === "same").length,
  };

  // Snapshot what's about to be overwritten before touching anything — a
  // safety net independent of git, for a dirty tree or a mustNotEdit file an
  // adopter edited against policy (feat-012, backups live in
  // .harness/backups/, gitignored).
  // The files the upgrade creates go into the backup as absent ones, so a restore removes
  // them (#111).
  // Claude Code wrappers for the shipped skills follow the harness (feat-071). The adopter's own
  // .claude/skills entries, and wrappers for its project skills, are never touched here.
  const shippedNames = skills.map((surface) => surface.slice("skills/".length, -1));
  const wrapperPlan = planSkillWrappers(root, shippedNames, { source: HARNESS_ROOT });
  const wrapperWrites = wrapperPlan.filter((item) => item.action !== "clash");
  const toCreate = createMissingInstanceFiles(root, adopterManifest, { dryRun: true });
  for (const folder of GITKEEP_FOLDERS) {
    if (ensureGitkeep(root, folder, { dryRun: true })) toCreate.push(`.harness/${folder}/.gitkeep`);
  }
  report.backup = dryRun
    ? { skipped: true, reason: "dry run" }
    : createBackup(
        root,
        [...MUST_NOT_EDIT_SURFACES, ...skills, "templates/", ".harness/manifest.json"],
        HARNESS_ROOT,
        [
          ...report.migrated.map(({ from }) => from),
          ...commandFiles,
          ...toCreate,
          ...wrapperWrites.map((item) => item.file),
        ],
      );
  if (!dryRun) {
    migrateLegacySelfTests(root, report.migrated);
    // Every planned file is copied, unchanged ones included, as before the plan existed:
    // a copy also carries the file mode.
    for (const item of plan) {
      mkdirSync(path.dirname(item.dest), { recursive: true });
      copyFileSync(item.src, item.dest);
    }
    applySkillWrappers(root, wrapperWrites);
  }
  report.skillWrappers = {
    written: wrapperWrites.map((item) => item.file),
    clashes: wrapperPlan.filter((item) => item.action === "clash").map((item) => item.file),
  };
  // Anything else out of sync (a project skill's wrapper, one for a skill no longer shipped) is
  // the adopter's to regenerate with skills-sync.
  report.skillsSyncNeeded = planSkillWrappers(root, skillNames(root), { prune: true })
    .some((item) => item.action !== "clash" && !shippedNames.includes(item.name));
  const manifestUpgrade = upgradeManifest(root, { dryRun });
  if (manifestUpgrade.changed) {
    report.overwritten.push(`.harness/manifest.json classification (tests/${manifestUpgrade.kept.length > 0 ? " and the files listed below" : ""} added to productRoots)`);
  }
  report.keptInProductRoots = manifestUpgrade.kept;
  report.created = createMissingInstanceFiles(root, adopterManifest, { dryRun });
  for (const folder of GITKEEP_FOLDERS) {
    if (ensureGitkeep(root, folder, { dryRun })) report.created.push(`.harness/${folder}/.gitkeep`);
  }
  report.preserved.push(
    `Makefile, package.json, init.sh, .harness/manifest.json project productRoots, .harness/arch-rules.json, project skills in skills/, your own .claude/skills entries, docs/, README.md, the customisable templates (${keptTemplates.join(", ")}), all INSTANCE state`,
  );
}

function printCoreReport(report) {
  const { dryRun } = report;
  const { added, updated, unchanged } = report.files;
  console.log(
    dryRun
      ? `  Framework-owned files: ${updated.length} would change, ${added.length} would be added, ${unchanged} unchanged`
      : `  Framework-owned files: ${updated.length} changed, ${added.length} added, ${unchanged} unchanged`,
  );
  for (const file of updated) console.log(`    update  ${file}`);
  for (const file of added) console.log(`    add     ${file}`);
  console.log(dryRun ? "  Would overwrite (mustNotEdit CORE):" : "  Overwritten (mustNotEdit CORE):");
  for (const surface of report.overwritten) console.log(`    ${surface}`);
  if (report.migrated.length > 0) {
    console.log(dryRun ? "  Would migrate legacy harness self-tests:" : "  Migrated legacy harness self-tests:");
    for (const { from, to } of report.migrated) console.log(`    ${from} -> ${to}`);
  }
  if (report.created.length > 0) {
    console.log(dryRun ? "  Would create (new instance files, yours from then on):" : "  Created (new instance files, yours from now on):");
    for (const file of report.created) console.log(`    ${file}`);
    if (report.created.includes(".gitattributes")) {
      console.log("    Line-ending rules are new: apply them once, as their own commit, with");
      console.log('      git add --renormalize . && git commit -m "Normalize line endings"');
    }
    if (report.created.includes(".claude/settings.json")) {
      console.log("    Claude Code permission rules are new (they replace an empty {}): review the deny");
      console.log("      list before committing; docs/TOOLS.md explains each rule.");
    }
  }
  if (report.skillWrappers.written.length > 0) {
    console.log(dryRun ? "  Would write Claude Code wrappers for shipped skills:" : "  Wrote Claude Code wrappers for shipped skills:");
    for (const file of report.skillWrappers.written) console.log(`    ${file}`);
  }
  if (report.skillWrappers.clashes.length > 0) {
    console.log("  Kept, not written by npm run skills-sync but named like a shipped skill (rename yours so Claude Code finds the skill):");
    for (const file of report.skillWrappers.clashes) console.log(`    ${file}`);
  }
  if (report.skillsSyncNeeded) {
    console.log("  Claude Code wrappers for your project skills are missing or out of date: run npm run skills-sync");
  }
  console.log("  Never overwritten (adopter-owned):");
  for (const surface of report.preserved) console.log(`    ${surface}`);
  if (report.keptInProductRoots.length > 0) {
    console.log(`  ${dryRun ? "Would move" : "Moved"} to productRoots (your own files, which the framework's instance list does not name):`);
    for (const entry of report.keptInProductRoots) console.log(`    ${entry}`);
  }
}

function main() {
  const args = process.argv.slice(2);
  const unknown = args.filter((arg) => arg.startsWith("--") && arg !== "--dry-run" && arg !== "--apply-scripts" && arg !== "--scripts-only");
  const target = args.find((arg) => !arg.startsWith("--"));
  if (!target || unknown.length > 0) {
    if (unknown.length > 0) console.error(`unknown option ${unknown[0]}`);
    console.error("usage: node scripts/harness-upgrade.mjs <adopter-dir> [--dry-run] [--scripts-only | --apply-scripts]");
    process.exit(1);
  }
  const root = path.resolve(target);
  const dryRun = args.includes("--dry-run");
  const applyScripts = args.includes("--apply-scripts");
  const scriptsOnly = args.includes("--scripts-only");
  let report;
  try {
    report = upgrade(root, { dryRun, applyScripts, scriptsOnly });
  } catch (err) {
    console.error(`harness-upgrade: ${err.message}`);
    process.exit(1);
  }
  const scriptPath = (name) => process.cwd() === HARNESS_ROOT ? `scripts/${name}` : `"${path.join(HARNESS_ROOT, "scripts", name)}"`;
  console.log(`=== harness-upgrade: ${root}${dryRun ? " (dry run: nothing was written)" : ""} ===`);
  if (dryRun) {
    console.log("  Backup: none (dry run)");
  } else if (report.backup.skipped) {
    console.log(`  Backup: skipped (${report.backup.reason})`);
  } else {
    console.log(`  Backup: ${report.backup.id} (${report.backup.fileCount} file(s)) — restore with: node ${scriptPath("harness-backup.mjs")} restore ${report.backup.id} "${root}"`);
  }
  if (scriptsOnly) console.log("  Commands only. Agent manuals and other framework files stay untouched.");
  else printCoreReport(report);
  if (report.addedScripts.length > 0) {
    console.log(dryRun ? "  Would add harness commands to package.json:" : "  Added harness commands to package.json:");
    for (const { name, command } of report.addedScripts) console.log(`    "${name}": "${command}"`);
  }
  if (report.addedMakeTargets.length > 0) {
    console.log(dryRun ? "  Would add make targets to your Makefile:" : "  Added make targets to your Makefile:");
    console.log(`    ${report.addedMakeTargets.map(({ target }) => target).join(" ")}`);
  }
  if (report.missingScripts.length > 0) {
    let header = "  New harness commands — add them to package.json \"scripts\":";
    if (report.scriptsNotAdded) header = "  New harness commands — not added: package.json is formatted in a way the upgrade would change. Add them to \"scripts\":";
    else if (report.scriptsAddable) header = "  New harness commands — add them to package.json \"scripts\" (or rerun with --apply-scripts to add them):";
    console.log(header);
    for (const { name, command } of report.missingScripts) console.log(`    "${name}": "${command}",`);
  }
  if (report.missingMakeTargets.length > 0) {
    let header = "  New make targets — add them to your Makefile:";
    if (report.targetsNotAdded) header = "  New make targets — not added: your Makefile includes other files, so the upgrade cannot tell which targets it already has. Add those it lacks:";
    else if (report.targetsAddable) header = "  New make targets — add them to your Makefile (or rerun with --apply-scripts to add them):";
    console.log(header);
    for (const { block } of report.missingMakeTargets) {
      console.log("");
      for (const line of block.split("\n")) console.log(`    ${line}`);
    }
    console.log("");
  }
  if (scriptsOnly) {
    if (dryRun) console.log(`  Nothing was written. Apply with: node ${scriptPath("harness-upgrade.mjs")} "${target}" --scripts-only`);
    return;
  }
  if (report.checkWithoutArch.length > 0) {
    console.log("  The full check now runs the architecture rules after lint (feat-040) — yours does not yet:");
    for (const { surface, fix } of report.checkWithoutArch) console.log(`    ${surface}: ${fix}`);
  }
  if (report.checkFull) {
    const { kind, chain, applied } = report.checkFull;
    const lines = [`"check": "${RUNNER_CHECK}",`, `"check-full": ${JSON.stringify(chain)},`];
    if (applied) {
      console.log("  package.json: moved your check chain to check-full and pointed check at the scoping runner mode (feat-056, feat-062).");
    } else if (kind === "apply" && applyScripts && dryRun) {
      console.log("  package.json: would move your check chain to check-full and point check at the scoping runner mode:");
      for (const line of lines) console.log(`    ${line}`);
    } else if (kind === "apply") {
      console.log("  npm run check can now skip the slow layers for documentation-only changes (feat-056). Your check is a chain the");
      console.log("  harness shipped: rerun with --apply-scripts to move it to check-full, or write these two scripts yourself:");
      for (const line of lines) console.log(`    ${line}`);
    } else {
      console.log("  npm run check can now skip the slow layers for documentation-only changes (feat-056). Your check is customised,");
      console.log("  so it is never edited automatically; to opt in, write these two scripts yourself:");
      for (const line of lines) console.log(`    ${line}`);
    }
  }
  if (report.envNotIgnored) {
    console.log("  Your .gitignore does not ignore .env, so lanes will not copy it and a commit could pick it up (feat-061). Add:");
    for (const line of ENV_IGNORE_LINES) console.log(`    ${line}`);
  }
  if (report.legacyProgress) {
    console.log("  PROGRESS.md predates the generated dashboard — move its sessions to progress/ with:");
    console.log("    node scripts/framework-check.mjs progress-migrate");
  }
  console.log("");
  if (dryRun) {
    console.log(`  Nothing was written. Apply with: node ${scriptPath("harness-upgrade.mjs")} "${target}"${applyScripts ? " --apply-scripts" : ""}`);
    return;
  }
  console.log(
    "  Verify the upgraded repo: node scripts/framework-check.mjs selftest --full && npm run check && npm run check-arch",
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
