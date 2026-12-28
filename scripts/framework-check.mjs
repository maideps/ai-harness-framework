#!/usr/bin/env node

import { readFileSync, existsSync, statSync, writeFileSync, mkdirSync, mkdtempSync, readdirSync, renameSync, chmodSync, copyFileSync, rmSync, openSync, closeSync } from "node:fs";
import { execSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderHarnessDocs } from "./harness-docs.mjs";
import { QUALITY_CONFIG, runQualityGates, validateQualityConfig } from "./quality-gates.mjs";
import { skillNames, skillsUsedIn } from "./harness-report.mjs";
import { applySkillWrappers, planSkillWrappers, skillDescription as skillDescriptionIn } from "./skill-wrappers.mjs";

import {
  LAYERS,
  detectRuntime,
  productTest,
  resolveLayer,
  getInstallCommand,
  getVerifyChain,
} from "./stack-detect.mjs";

const mode = process.argv[2];
const args = process.argv.slice(3);

const requiredFiles = [
  "AGENTS.md",
  "CLAUDE.md",
  "codex.md",
  "GEMINI.md",
  "feature_list.json",
  "DECISIONS.md",
  "session-handoff.md",
  "Makefile",
  "init.sh",
];

// Reserved exit code the optional multi-repo component's verify-all (templates/multi-repo/
// verify-all.mjs) uses to report "ran, but nothing was verified yet" honestly as SKIP rather
// than as a silent PASS (exit 0) — the two must stay distinguishable by exit code alone, since
// this runner only inspects the child process's exit status (#24). Keep both copies of this
// constant in sync.
const MULTI_REPO_VERIFY_ALL_SKIP = 42;

const requiredDirs = ["docs", "templates", "scripts", ".harness", "skills"];
// Docs a fresh adopter must fill in with project-specific content before shipping (#23).
// Checked by diffing against their own template source (manifest-declared), not by matching
// bracketed marker strings — those drift out of the templates' prose independently of whether
// a doc was actually filled in, which is exactly how this check went silently vacuous before.
const PLACEHOLDER_DOCS = ["README.md", "docs/PRODUCT.md", "docs/quality-document.md"];
const FRAMEWORK_PACKAGE_DESCRIPTION =
  "A general-purpose AI agent harness framework for building reliable, predictable multi-session engineering workflows";
const requiredMakeTargets = [
  "check",
  "lint",
  "typecheck",
  "test",
  "build",
  "e2e",
  "check-arch",
  "verify-feature",
  "verify-all",
  "quality",
  "lane-new",
  "lane-list",
  "lane-land",
  "lane-drop",
  "lane-suggest",
  "migrate-feature-state",
  "add-feature",
  "activate",
  "create-harness",
  "harness-upgrade",
  "harness-audit",
  "backup-list",
  "backup-pin",
  "backup-unpin",
  "backup-restore",
  "report",
  "sweep",
  "session-start",
  "session-end",
  "clean-check",
  "hooks-install",
  "hooks-uninstall",
  "setup",
  "dev",
  "help",
];
const allowedStates = new Set(["planned", "active", "blocked", "passing"]);
const allowedStatusValues = new Set(["not_started", "in_progress", "blocked", "passing"]);

// Harness files (feature_list.json, state shards, trails) are written with LF on every OS,
// matching the shipped .gitattributes; os.EOL would write CRLF on Windows and make Git warn.
const EOL = "\n";

function fail(message) {
  console.error(`FAIL: ${message}`);
  process.exit(1);
}

function pass(message) {
  console.log(`PASS: ${message}`);
}

function readText(path) {
  return readFileSync(path, "utf8");
}

function readJson(path) {
  return JSON.parse(readText(path));
}

function ensureExists(path) {
  if (!existsSync(path)) {
    fail(`${path} is missing`);
  }
}

function ensureProgressArtifact() {
  if (
    !existsSync("PROGRESS.md") &&
    !existsSync("progress.md") &&
    !existsSync("claude-progress.md")
  ) {
    fail(
      "missing progress artifact: require PROGRESS.md (or legacy progress.md) or claude-progress.md",
    );
  }
}

function getFeatureState(feature) {
  if (typeof feature.state === "string") {
    return feature.state;
  }
  if (typeof feature.status === "string") {
    if (feature.status === "not_started") return "planned";
    if (feature.status === "in_progress") return "active";
    return feature.status;
  }
  return undefined;
}

function getFeatureDependencies(feature) {
  return Array.isArray(feature.dependencies) ? feature.dependencies : [];
}

const generatedProgressStart = "<!-- BEGIN GENERATED PROGRESS -->";
const generatedProgressEnd = "<!-- END GENERATED PROGRESS -->";

// Files the operating system or a file manager drops into any folder (.DS_Store, Thumbs.db,
// desktop.ini) or hidden dotfiles: never content, so the folder checks skip them instead of
// failing lint (#120).
function isOsMetadata(name) {
  return name.startsWith(".") || /^(thumbs\.db|desktop\.ini)$/i.test(name);
}

function progressSessions() {
  const directory = "progress";
  if (!existsSync(directory)) {
    return [];
  }
  if (!statSync(directory).isDirectory()) {
    fail("progress must be a directory containing one file per session");
  }

  const sessions = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (isOsMetadata(entry.name)) continue;
    const match = entry.name.match(/^(\d{3,})-(\d{4}-\d{2}-\d{2})\.md$/);
    if (!entry.isFile() || !match) {
      fail(`unexpected entry in progress/: ${entry.name} (expected NNN-YYYY-MM-DD.md)`);
    }
    const [, numberText, date] = match;
    const number = Number(numberText);
    if (number < 1 || String(number).padStart(3, "0") !== numberText) {
      fail(`progress/${entry.name} has a non-canonical session number`);
    }
    const dateValue = new Date(`${date}T00:00:00Z`);
    if (Number.isNaN(dateValue.getTime()) || dateValue.toISOString().slice(0, 10) !== date) {
      fail(`progress/${entry.name} has an invalid session date`);
    }
    const heading = readText(path.join(directory, entry.name)).split(/\r?\n/, 1)[0];
    const headingMatch = heading.match(/^### Session (\d{3,}) — (\d{4}-\d{2}-\d{2})(?: — .*)?$/);
    if (!headingMatch || Number(headingMatch[1]) !== number || headingMatch[2] !== date) {
      fail(`progress/${entry.name} must start with a matching "### Session ${numberText} — ${date}" heading (three #, em dashes; an optional " — <title>" may follow). node scripts/framework-check.mjs progress-new "<title>" writes a new note with the right heading`);
    }
    sessions.push({ number, date, heading, filename: entry.name });
  }

  const seen = new Set();
  for (const session of sessions) {
    if (seen.has(session.number)) {
      fail(`progress/ has a duplicate session number: Session ${session.number} appears more than once`);
    }
    seen.add(session.number);
  }
  sessions.sort((a, b) => a.number - b.number);
  for (let i = 0; i < sessions.length; i++) {
    if (sessions[i].number !== i + 1) {
      fail(`progress/ is missing Session ${i + 1}`);
    }
  }
  return sessions;
}

// Features with evidence, the newest first.
function featuresByEvidence(features) {
  return features
    .map((feature, index) => {
      const rawEvidence = typeof feature.evidence === "string" ? feature.evidence.trim() : "";
      let evidence = rawEvidence.replace(/\s+/g, " ");
      let evidenceTimestamp;
      try {
        const parsed = JSON.parse(rawEvidence);
        if (parsed && typeof parsed === "object" && typeof parsed.summary === "string") {
          evidence = parsed.summary.trim().replace(/\s+/g, " ");
          evidenceTimestamp = typeof parsed.timestamp === "string" ? parsed.timestamp : undefined;
        }
      } catch {
        // Older evidence is stored as a plain string.
      }
      const stamp = evidenceTimestamp ?? evidence.match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?/)?.[0];
      return {
        feature,
        evidence: evidenceTimestamp ? `${evidence} (${evidenceTimestamp})` : evidence,
        index,
        timestamp: stamp ? Date.parse(stamp) : Number.NEGATIVE_INFINITY,
      };
    })
    .filter((item) => item.evidence)
    .sort((a, b) => b.timestamp - a.timestamp || b.index - a.index);
}

function latestFeatureEvidence(features) {
  return featuresByEvidence(features)[0];
}

function generatedProgressContent() {
  const { features } = loadFeaturesWithState();
  const active = features.filter((feature) => getFeatureState(feature) === "active");
  const passing = features.filter((feature) => getFeatureState(feature) === "passing");
  const blocked = features.filter((feature) => getFeatureState(feature) === "blocked");
  const planned = features.filter((feature) => getFeatureState(feature) === "planned");
  const label = (feature) => `${feature.id} — ${feature.name}`;
  const latest = latestFeatureEvidence(features);
  const sessions = progressSessions();
  const list = (items) => items.length ? items.map(label).join(", ") : "none";

  return [
    "## Current Verified State",
    "",
    "- Project root: this repository",
    "- Primary startup command: `./init.sh`",
    "- Primary verification command: `make check` (make-free equivalent: `npm run check`)",
    `- Active feature: ${list(active)}`,
    `- Passing features (${passing.length}): ${list(passing)}`,
    `- Failing/blocked features: ${list(blocked)}`,
    `- Planned features (${planned.length}): ${list(planned)}`,
    `- Last evidence: ${latest ? `${label(latest.feature)} — ${latest.evidence}` : "none"}`,
    "",
    "## Session Index",
    "",
    ...(sessions.length
      ? sessions.map((session) => `- [${session.heading.slice(4)}](progress/${session.filename})`)
      : ["- No sessions recorded yet."]),
  ].join("\n");
}

function replaceGeneratedProgress(content, progressFile) {
  const startCount = content.split(generatedProgressStart).length - 1;
  const endCount = content.split(generatedProgressEnd).length - 1;
  if (startCount !== 1 || endCount !== 1) {
    fail(`${progressFile} must contain exactly one generated progress block`);
  }
  const start = content.indexOf(generatedProgressStart);
  const end = content.indexOf(generatedProgressEnd);
  if (end < start) {
    fail(`${progressFile} has generated progress markers in the wrong order`);
  }
  const prefix = content.slice(0, start + generatedProgressStart.length);
  const suffix = content.slice(end);
  // The file's own line endings: mixed ones made git report an unchanged dashboard as modified.
  const eol = content.match(/\r?\n/)?.[0] ?? "\n";
  return [prefix, ...normalizeEol(generatedProgressContent()).split("\n"), suffix].join(eol);
}

// The skeleton of a session note: the exact heading lint requires, and the sections every note
// in this format has. Starting from it is mechanical; agents who wrote the heading by hand often
// got it wrong and lost turns after lint failed (feat-036, D-047).
const SESSION_NOTE_SECTIONS = [
  "Goal",
  "Sprint contract",
  "Completed",
  "Verification run",
  "Files or artifacts updated",
  "Mistakes caught",
  "Skills used",
  "Known risk or unresolved issue",
  "Next best step",
];
// Nobody writes the contract again: it is the declaration (feat-082).
const SPRINT_CONTRACT = "the approved declaration and recorded clarifications of each feature worked on";

function localDate(now = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function newProgressNote(title) {
  if (typeof title !== "string" || !title.trim() || /[\r\n]/.test(title)) {
    fail('usage: node scripts/framework-check.mjs progress-new "<one-line session title>"');
  }
  const sessions = progressSessions();
  const number = String(sessions.length + 1).padStart(3, "0");
  const date = localDate();
  const file = path.join("progress", `${number}-${date}.md`);
  mkdirSync("progress", { recursive: true });
  if (existsSync(file)) {
    fail(`${file} already exists; edit it instead`);
  }
  const singleNote = singleNoteMode();
  // What updateProgress would refuse is refused before the note exists.
  qualityDocument();
  if (singleNote) ensureHandoffReplaceable();
  // Skills used comes from the skill loads recorded since the previous note (feat-060).
  const skillsUsed = sessionSkillsForNewNote(`progress/${number}-${date}.md`);
  const lines = [
    `### Session ${number} — ${date} — ${title.trim()}`,
    "",
    ...(singleNote
      ? [FACTS_START, ...sessionFacts(sessions.at(-1), skillsUsed), FACTS_END, "", ...SINGLE_NOTE_FIELDS.map((field) => `- ${field}: `)]
      : SESSION_NOTE_SECTIONS.map((section) => `- ${section}: ${{ "Skills used": skillsUsed, "Sprint contract": SPRINT_CONTRACT }[section] ?? ""}`)),
    "",
  ];
  writeFileSync(file, lines.join(EOL), "utf8");
  pass(`Created ${file.split(path.sep).join("/")} — fill in ${singleNote ? `its ${SINGLE_NOTE_FIELDS.length} fields, then run ${PROGRESS_UPDATE}` : "each section before the session ends"}`);
  if (["PROGRESS.md", "progress.md", "claude-progress.md"].some(existsSync)) {
    updateProgress();
  }
}

// A short start-of-session briefing, so a new session needn't read all of feature_list.json
// (52 KB in this repository, growing with every feature): the active feature, what can start
// next, stale evidence, and the latest session note's risks and next step (feat-037, D-048).
// ./init.sh prints it. Read-only; never fails on a missing piece.
function noteField(text, label) {
  const field = noteText(text, label);
  if (!field) return "";
  // Nested bullets read as one line; the brief dropped them, and with them the risks of five
  // sessions in a row (feat-081).
  const value = field.nested.reduce((joined, line) => {
    const item = line.trim().match(/^[-*+]\s+(.*)$/);
    return `${joined}${!joined ? "" : item && !joined.endsWith(":") ? "; " : " "}${item ? item[1] : line.trim()}`;
  }, field.inline);
  return value.length > 400 ? `${value.slice(0, 397)}...` : value;
}

// A field of a session note: the text after its label, and the indented lines under it without
// their common indent. null when the note does not have the field.
function noteText(text, label) {
  const lines = normalizeEol(text).split("\n");
  const start = lines.findIndex((line) => line.startsWith(`- ${label}:`));
  if (start === -1) return null;
  const below = lines.slice(start + 1);
  const end = below.findIndex((line) => /^\S/.test(line));
  const nested = (end === -1 ? below : below.slice(0, end)).map((line) => line.trimEnd()).filter((line) => !/^\s*[-*+]?$/.test(line));
  const indent = Math.min(...nested.map((line) => line.search(/\S/)));
  return { inline: lines[start].slice(label.length + 3).trim(), nested: nested.map((line) => line.slice(indent)) };
}

// lookupPullRequest: false leaves out the open-pull-request line, which asks gh over the network;
// context-cost measures the brief that way so lint stays offline (feat-069).
function sessionBrief({ lookupPullRequest = true } = {}) {
  const clip = (text, length = 200) => (text && text.length > length ? `${text.slice(0, length - 3)}...` : text ?? "");
  const lines = ["=== Session brief ==="];
  if (isGitRepo()) {
    const status = gitCapture(["status", "--porcelain"]) ?? "";
    const changed = status.split(/\r?\n/).filter(Boolean).length;
    lines.push(`Branch ${getCurrentBranch() || "(detached)"} at ${gitCapture(["log", "-1", "--format=%h %s"]) ?? "(no commits)"}${changed ? `; ${changed} uncommitted change(s)` : ""}`);
    // A session started by mistake on finished work notices it (feat-067). Only off the default
    // branch and with an origin to ask about; a missing or failing gh prints nothing.
    const branch = getCurrentBranch();
    if (lookupPullRequest && branch && branch !== defaultBranchName() && gitCapture(["remote", "get-url", "origin"]) !== null) {
      const { url } = openPullRequestFor(branch, { timeoutMs: 5000 });
      if (url) lines.push(`Pull request already open for ${branch}: ${url} — its work is proposed; to start a new feature, use npm run next instead of continuing here`);
    }
  }

  if (existsSync("feature_list.json")) {
    const { features } = loadFeaturesWithState();
    const byId = new Map(features.map((feature) => [feature.id, feature]));
    const stateOf = (feature) => getFeatureState(feature) ?? "planned";
    const counts = {};
    for (const feature of features) counts[stateOf(feature)] = (counts[stateOf(feature)] ?? 0) + 1;
    lines.push(`Features: ${features.length} (${Object.entries(counts).map(([state, count]) => `${count} ${state}`).join(", ")})`);
    lines.push(autonomyLine());

    const active = features.filter((feature) => stateOf(feature) === "active");
    if (active.length === 0) lines.push("Active: none");
    for (const feature of active) {
      lines.push(`Active: ${feature.id} — ${feature.name}`);
      lines.push(`  behavior: ${clip(feature.behavior, 300)}`);
      lines.push(`  layers: ${(feature.layers ?? []).map((layer) => layer.cmd).join(" | ")}`);
      if (feature.clarifications === "skipped") lines.push("  clarifications: skipped — activated with --skip-clarify; its questions were never answered");
    }

    const ready = (feature) => featureStartable(feature, byId);
    const planned = features.filter((feature) => stateOf(feature) === "planned");
    const startable = planned.filter(ready);
    const waiting = planned.filter((feature) => !ready(feature));
    if (startable.length) lines.push(`Can start next: ${startable.slice(0, 5).map((feature) => `${feature.id} ${feature.name}`).join("; ")}${startable.length > 5 ? `; +${startable.length - 5} more` : ""}`);
    if (waiting.length) lines.push(`Waiting on dependencies: ${waiting.slice(0, 5).map((feature) => `${feature.id} (needs ${feature.dependencies.join(", ")})`).join("; ")}${waiting.length > 5 ? `; +${waiting.length - 5} more` : ""}`);
    const blocked = features.filter((feature) => stateOf(feature) === "blocked");
    if (blocked.length) lines.push(`Blocked: ${blocked.map((feature) => feature.id).join(", ")}`);
    const stale = features.filter(hasStaleEvidence);
    if (stale.length) lines.push(`Stale evidence (layers changed after passing — re-run verify-feature): ${stale.map((feature) => feature.id).join(", ")}`);
    const unreviewed = features.filter((feature) => stateOf(feature) === "passing" && parseEvidence(feature)?.review === "skipped");
    if (unreviewed.length) lines.push(`review: skipped (passed with verify-feature --skip-review, no fresh-context review): ${unreviewed.map((feature) => feature.id).join(", ")}`);
  }

  let latest;
  if (existsSync("progress") && statSync("progress").isDirectory()) {
    // progressSessions() exits on a malformed archive (lint's job to report); ./init.sh calls the
    // brief with `|| true`, so that never stops a session from starting.
    const sessions = progressSessions();
    latest = sessions.at(-1);
    if (latest) {
      const text = readText(path.join("progress", latest.filename));
      lines.push(`Last session: ${latest.heading.replace(/^###\s*/, "")}`);
      const risk = noteField(text, "Known risk or unresolved issue");
      const next = noteField(text, "Next best step");
      if (risk) lines.push(`  known risk: ${risk}`);
      if (next) lines.push(`  next step: ${next}`);
    }
  }
  if (singleNoteMode()) {
    if (!handoffIsCurrent(latest ? progressSessions() : [])) lines.push(`${HANDOFF_FILE} is out of date; ignore it until you run ${PROGRESS_UPDATE}`);
  } else if (existsSync(HANDOFF_FILE) && isGitRepo()) {
    const changed = gitCapture(["log", "-1", "--format=%cs", "--", HANDOFF_FILE]);
    if (changed) {
      lines.push(`${HANDOFF_FILE} last changed ${changed}${latest && handoffOlderThan(latest) ? ` — older than the latest session note; ignore it and follow ${notePath(latest)}` : ""}`);
    }
  }
  lines.push("Details: feature_list.json for the features above; progress/ for earlier sessions.");
  return lines.join(EOL);
}

function updateProgress() {
  const progressFile = ["PROGRESS.md", "progress.md", "claude-progress.md"].find(existsSync);
  if (!progressFile) {
    fail("missing PROGRESS.md — create it from templates/progress.md");
  }
  const current = readText(progressFile);
  const updated = replaceGeneratedProgress(current, progressFile);
  const singleNote = singleNoteMode();
  // Everything that can refuse comes before the first write.
  const quality = qualityDocument();
  const replaced = singleNote ? ensureHandoffReplaceable() : null;
  const sessions = singleNote ? progressSessions() : [];
  if (singleNote) refreshOpenNote(sessions);
  if (updated !== current) {
    writeFileSync(progressFile, updated, "utf8");
  }
  pass(`Generated current state and session index in ${progressFile}`);
  if (quality) {
    if (!quality.isCurrent) writeFileSync(QUALITY_FILE, quality.updated, "utf8");
    pass(`Generated the verified features in ${QUALITY_FILE}`);
  }
  if (!singleNote) return;
  if (!handoffIsCurrent(sessions)) writeFileSync(HANDOFF_FILE, generatedHandoff(sessions), "utf8");
  pass(`Generated ${HANDOFF_FILE} from the feature state and the latest session note${replaced ? `; the hand-written text stays in git: git show ${replaced}:./${HANDOFF_FILE}` : ""}`);
}

// Lifecycle commands (add-feature, activate, a recorded pass) change feature state, which the
// generated dashboard renders; refresh it so the next lint does not fail on a stale PROGRESS.md.
// It runs as a child process because progress-update fails hard on invalid session notes, and a
// refresh problem must not undo a lifecycle change: it becomes a warning. Repositories whose
// progress log has no generated block (not yet upgraded) are left alone.
function refreshProgressDashboard() {
  const progressFile = ["PROGRESS.md", "progress.md", "claude-progress.md"].find(existsSync);
  if (!progressFile || !readText(progressFile).includes(generatedProgressStart)) {
    return;
  }
  const result = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "progress-update"], {
    encoding: "utf8",
  });
  if (result.error || result.status !== 0) {
    const reason = `${result.stderr ?? ""}${result.stdout ?? ""}`.trim().split(/\r?\n/).pop() ?? "unknown error";
    console.log(`[WARN] ${progressFile} was not refreshed (${reason}); run node scripts/framework-check.mjs progress-update`);
  }
}

// Adopters from before the generated dashboard keep every session in one PROGRESS.md. Move each
// "### Session NNN — YYYY-MM-DD" entry, text unchanged, to progress/NNN-YYYY-MM-DD.md and turn
// PROGRESS.md into the generated dashboard; what came before the first session (the hand-kept
// state block) is replaced by it. Everything is checked before anything is written (feat-019).
function migrateProgressLog() {
  const progressFile = ["PROGRESS.md", "progress.md", "claude-progress.md"].find(existsSync);
  if (!progressFile) {
    fail("missing PROGRESS.md — nothing to migrate");
  }
  const content = readText(progressFile).replace(/\r\n/g, "\n");
  if (content.includes(generatedProgressStart)) {
    pass(`${progressFile} already uses the generated dashboard — nothing to migrate`);
    return;
  }
  const headings = [...content.matchAll(/^### Session (\d+) — (\d{4}-\d{2}-\d{2})(?: — .*)?$/gm)];
  if (headings.length === 0) {
    fail(`${progressFile} has no "### Session NNN — YYYY-MM-DD" entries to migrate`);
  }
  const sessions = headings.map((match, index) => {
    const number = String(Number(match[1])).padStart(3, "0");
    const end = index + 1 < headings.length ? headings[index + 1].index : content.length;
    const text = content.slice(match.index, end).trimEnd().replace(/^### Session \d+/, `### Session ${number}`);
    return { number: Number(match[1]), file: path.join("progress", `${number}-${match[2]}.md`), text };
  });
  const numbers = sessions.map((session) => session.number).sort((a, b) => a - b);
  if (numbers.some((number, index) => number !== index + 1)) {
    fail(`${progressFile} sessions must be numbered 1..${numbers.length} without gaps or repeats; nothing was migrated`);
  }
  for (const session of sessions) {
    if (existsSync(session.file)) {
      fail(`${session.file} already exists; nothing was migrated`);
    }
  }
  mkdirSync("progress", { recursive: true });
  for (const session of sessions) {
    writeFileSync(session.file, `${session.text}${EOL}`, "utf8");
  }
  writeFileSync(
    progressFile,
    [
      "# Progress Log",
      "",
      "Generated current-state dashboard and index of the per-session notes in `progress/`.",
      "",
      "After adding or updating a session note, regenerate this file with `node scripts/framework-check.mjs progress-update`.",
      "",
      generatedProgressStart,
      generatedProgressEnd,
      "",
    ].join(EOL),
    "utf8",
  );
  updateProgress();
  pass(`Migrated ${sessions.length} session(s) from ${progressFile} to progress/`);
}

// ---- One hand-written note per session (feat-081, D-084) --------------------------------
// With "singleNote": true in the manifest, progress-new fills a facts block in the note from
// git, .harness/state/ and the local logs, and asks for four fields; progress-update generates
// session-handoff.md from the state and that note. Lint compares the handoff with tracked files
// only, as it does PROGRESS.md, so it needs no git history: what git says is written into the
// note once, and stays as it was when the session closed.

const HANDOFF_FILE = "session-handoff.md";
const HANDOFF_MARK = "<!-- GENERATED by progress-update from .harness/state/ and the latest session note: do not edit -->";
const FACTS_START = "<!-- BEGIN GENERATED SESSION FACTS -->";
const FACTS_END = "<!-- END GENERATED SESSION FACTS -->";
const DECISIONS_FIELD = "Decisions not in DECISIONS.md";
const RISK_FIELD = "Known risk or unresolved issue";
const NEXT_FIELD = "Next best step";
const SINGLE_NOTE_FIELDS = ["Mistakes caught", DECISIONS_FIELD, RISK_FIELD, NEXT_FIELD];
const PROGRESS_UPDATE = "node scripts/framework-check.mjs progress-update";

function singleNoteMode() {
  if (!existsSync(".harness/manifest.json")) return false;
  const { singleNote = false } = readJson(".harness/manifest.json");
  if (typeof singleNote !== "boolean") fail("manifest singleNote must be true or false");
  return singleNote;
}

function notePath(session) {
  return `progress/${session.filename}`;
}

// The commit that added a note, or null: not committed yet, or no git repository.
function noteCommit(session) {
  return gitCapture(["log", "-1", "--diff-filter=A", "--format=%H", "--", notePath(session)]) || null;
}

// The text before, between and after a pair of marks. null without them.
function splitMarks(text, file, startMark, endMark, what) {
  const starts = text.split(startMark).length - 1;
  const ends = text.split(endMark).length - 1;
  if (starts === 0 && ends === 0) return null;
  if (starts !== 1 || ends !== 1 || text.indexOf(endMark) < text.indexOf(startMark)) {
    fail(`${file} must have one pair of marks around its generated ${what}: ${startMark} and ${endMark}`);
  }
  const [before, rest] = text.split(startMark);
  const [inside, after] = rest.split(endMark);
  return { before, inside, after };
}

// The facts block of a note: the text before it, its lines and the text after it. null without one.
function splitFacts(text, file) {
  const parts = splitMarks(text, file, FACTS_START, FACTS_END, "session facts");
  return parts && { before: parts.before, facts: normalizeEol(parts.inside).trim().split("\n"), after: parts.after };
}

function listed(items, separator = ", ", limit = 12) {
  const more = items.length - limit;
  return `${items.slice(0, limit).join(separator)}${more > 0 ? `${separator}and ${more} more` : ""}`;
}

function decisionTitles(text) {
  return normalizeEol(text ?? "").split("\n").filter((line) => /^### D-\d+:/.test(line)).map((line) => line.slice(4).trim());
}

// What a failed or refused verify-feature leaves in its local log folder, so the note can say so.
function failedAttemptPath(featureId) {
  return `.harness/logs/${featureId}/last-failure.json`;
}

function recordFailedAttempt(featureId, { refusal, layers, review }) {
  const reason = refusal ?? (layers.some((layer) => layer.result === "FAIL") ? undefined : "a check outside the layers failed");
  const commit = gitCapture(["rev-parse", "--short", "HEAD"]);
  try {
    verificationLogDir(featureId);
    writeFileSync(failedAttemptPath(featureId), `${JSON.stringify({ feature: featureId, timestamp: new Date().toISOString(), commit, reason, layers, review }, null, 2)}${EOL}`, "utf8");
  } catch (error) {
    console.error(`WARN: could not record the failed attempt in ${failedAttemptPath(featureId)}: ${error.message}`);
  }
}

function describeAttempt({ id, result, commit, timestamp, bound, reason, layers = [], review }, findings = "") {
  const details = layers.map((layer) => `${layer.label} ${layer.result}${layer.result === "PASS" && layer.skipReported ? " (SKIP reported)" : ""}`);
  if (reason) details.push(`refused: ${reason}`);
  if (review === "skipped") details.push("review skipped by a person");
  else if (review?.reviewer) details.push(`review by ${review.reviewer}${findings}`);
  if (result === "PASS" && bound !== true) details.push("not bound to a commit");
  return `${id} ${result}${commit ? ` at ${commit}` : ""} (${timestamp})${details.length ? ` — ${details.join("; ")}` : ""}`;
}

// The newest result of the gate for these features: recorded evidence, or a failure in the log.
function lastGateAttempt(features) {
  const attempts = features.flatMap((feature) => {
    const evidence = getFeatureState(feature) === "passing" ? parseEvidence(feature) : null;
    let failure = null;
    try {
      failure = readJson(failedAttemptPath(feature.id));
    } catch {
      // never failed here, or in another clone
    }
    return [evidence && { ...evidence, id: feature.id, result: "PASS" }, failure && { ...failure, id: feature.id, result: "FAIL" }];
  });
  const [last] = attempts.filter((attempt) => attempt?.timestamp).sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
  return last ? describeAttempt(last, reviewFindings(last.id)) : "none recorded";
}

// What a feature's review found, as it follows the reviewer's name; "" when its file is not here.
function reviewFindings(featureId, none = "") {
  const file = reviewPath(featureId);
  if (!existsSync(file)) return "";
  const { findings } = parseReview(readText(file));
  const count = (status) => findings.filter((finding) => finding.status === status).length;
  const open = count("open");
  return findings.length > 0 ? `: ${count("fixed")} fixed, ${count("accepted")} accepted${open > 0 ? `, ${open} open` : ""}` : none;
}

// Where a session's facts start: the commit that added the previous note. The first note covers
// the whole history. A commit git cannot name is reported as unknown, never guessed; in a shallow
// clone the oldest commit seems to add every file.
function factsBoundary(previous) {
  if (gitCapture(["rev-parse", "--verify", "--quiet", "HEAD"]) === null) return { unknown: "no git history here" };
  if (!previous) return { commit: null };
  const commit = noteCommit(previous);
  return commit && !isShallowEdge(commit) ? { commit } : { unknown: `git has no commit for ${notePath(previous)}` };
}

// The oldest commit of a shallow clone: git shows it as if it had added every file.
function isShallowEdge(commit) {
  return gitCapture(["rev-parse", "--is-shallow-repository"]) === "true" && gitCapture(["rev-parse", "--verify", "--quiet", `${commit}^`]) === null;
}

function gitLines(...args) {
  return (gitCapture(["-c", "core.quotePath=false", ...args]) ?? "").split(/\r?\n/).filter(Boolean);
}

// The ids whose state changed after a commit, in later commits or in the working tree.
function featuresTouchedSince(commit) {
  const files = [...gitLines("diff", "--name-only", "--relative", commit, "--", featureStateDir), ...gitLines("ls-files", "--others", "--exclude-standard", "--", featureStateDir)];
  return new Set(files.map((file) => path.posix.basename(file, ".json")));
}

function sessionFacts(previous, skillsUsed) {
  const { commit, unknown } = factsBoundary(previous);
  const { features } = existsSync("feature_list.json") ? loadFeaturesWithState() : { features: [] };
  const touched = commit ? featuresTouchedSince(commit) : new Set();
  const worked = features.filter((feature) => {
    const state = getFeatureState(feature) ?? "planned";
    return state === "active" || touched.has(feature.id) || (commit === null && state !== "planned");
  });
  const names = listed(worked.map((feature) => `${feature.id} — ${feature.name} (${getFeatureState(feature)})`), "; ");
  const facts = [
    `- Features: ${unknown ? `${names || "none active"}; the rest unknown (${unknown})` : names || "none"}`,
    // Without a boundary the newest attempt may be from an earlier session; its date says so.
    `- Last gate attempt: ${lastGateAttempt(unknown ? features : worked)}`,
  ];
  if (unknown) {
    facts.push(`- Commits: unknown (${unknown})`, `- Files changed: unknown (${unknown})`);
  } else {
    const commits = gitLines("log", "--no-merges", "--format=%h %s", ...(commit ? [`${commit}..HEAD`] : ["HEAD"]), "--", ".");
    const files = (commit ? gitLines("diff", "--name-only", "--no-renames", "--relative", commit, "HEAD") : gitLines("ls-tree", "-r", "--name-only", "HEAD"))
      .filter((file) => !isBookkeepingPath(file))
      .sort();
    facts.push(`- Commits (${commits.length}): ${listed(commits, "; ") || "none"}`, `- Files changed (${files.length}): ${listed(files, ", ", 20) || "none"}`);
  }
  const uncommitted = uncommittedCodePaths() ?? [];
  if (uncommitted.length > 0) facts.push(`- Not committed when written (${uncommitted.length}): ${listed(uncommitted)}`);
  if (unknown) {
    facts.push(`- Decisions recorded: unknown (${unknown})`);
  } else {
    const before = new Set(commit ? decisionTitles(gitCapture(["show", `${commit}:./DECISIONS.md`])) : []);
    const recorded = decisionTitles(existsSync("DECISIONS.md") ? readText("DECISIONS.md") : "").filter((title) => !before.has(title));
    facts.push(`- Decisions recorded (${recorded.length}): ${listed(recorded, "; ") || "none"}`);
  }
  return [...facts, `- Skills used: ${skillsUsed}`];
}

// Whether a commit already holds a note. While a conflict is being resolved the note coming in is
// in the other side's commit, not in HEAD. Two lanes that close at once take the same number, so
// a committed note may also be there under another number: same date, title and facts.
function noteIsCommitted(session, facts) {
  const file = notePath(session);
  const lines = [session.heading.slice(session.heading.indexOf(" — ")), ...facts].flatMap((line) => ["-e", line]);
  return ["HEAD", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REBASE_HEAD"].some((ref) =>
    gitCapture(["cat-file", "-e", `${ref}:./${file}`]) !== null || gitCapture(["grep", "-l", "-F", "--all-match", ...lines, ref, "--", "progress"]) !== null);
}

// The latest note's facts, brought up to date while the note is not committed; a committed note
// is history. Skills named by hand stay: the log only knows the ones loaded by command.
function refreshOpenNote(sessions) {
  const latest = sessions.at(-1);
  if (!latest) return;
  const file = notePath(latest);
  const text = readText(file);
  const parts = splitFacts(text, file);
  if (!parts || noteIsCommitted(latest, parts.facts)) return;
  const skills = [...new Set([...(skillsUsedIn(parts.facts.join("\n")) ?? []), ...skillsLoadedForNote(file)])];
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const facts = sessionFacts(sessions.at(-2), skills.join(", ") || "none").join(eol);
  const updated = `${parts.before}${FACTS_START}${eol}${facts}${eol}${FACTS_END}${parts.after}`;
  if (updated !== text) writeFileSync(file, updated, "utf8");
}

// session-handoff.md is replaced only when it is generated already or git holds its text. Returns
// the commit that holds a hand-written one.
function ensureHandoffReplaceable() {
  const text = existsSync(HANDOFF_FILE) ? readText(HANDOFF_FILE) : HANDOFF_MARK;
  if (text.includes(HANDOFF_MARK)) return null;
  // The text itself, not git status: a file marked skip-worktree looks unchanged. gitCapture
  // drops the last line break.
  const held = gitCapture(["show", `HEAD:./${HANDOFF_FILE}`]);
  if (held === null || normalizeEol(held) !== normalizeEol(text).replace(/\n$/, "")) {
    fail(`${HANDOFF_FILE} was written by hand and git does not hold this text, so it was not replaced and nothing was written. Move what the next session needs into the session note, then commit the file or restore it (git restore ${HANDOFF_FILE}), and run ${PROGRESS_UPDATE}`);
  }
  return gitCapture(["log", "-1", "--format=%h", "--", HANDOFF_FILE]);
}

function noteSection(text, label) {
  const field = text === null ? null : noteText(text, label);
  if (!field || (!field.inline && field.nested.length === 0)) return ["- Nothing recorded in the note."];
  return field.inline ? [`- ${field.inline}`, ...field.nested.map((line) => `  ${line}`)] : field.nested;
}

function generatedHandoff(sessions) {
  const { features } = existsSync("feature_list.json") ? loadFeaturesWithState() : { features: [] };
  const inState = (state) => features.filter((feature) => getFeatureState(feature) === state);
  const names = (items) => items.map((feature) => `${feature.id} — ${feature.name}`).join(", ");
  const active = inState("active");
  const stale = features.filter(hasStaleEvidence);
  const latest = sessions.at(-1);
  const text = latest ? readText(notePath(latest)) : null;
  const verified = latestFeatureEvidence(inState("passing"));
  const evidence = verified ? parseEvidence(verified.feature) : null;
  return [
    "# Session Handoff",
    "",
    HANDOFF_MARK,
    "",
    latest ? `Source: [${latest.heading.slice(4)}](${notePath(latest)}). Write in the note, not here, then run \`${PROGRESS_UPDATE}\`.` : "No session note yet.",
    "",
    "## Current Objective",
    "",
    ...(active.length === 0 ? ["- Active: none"] : active.flatMap((feature) => [`- Active: ${names([feature])}`, `  - Behavior: ${feature.behavior ?? ""}`, `  - Verification: ${feature.verification ?? ""}`])),
    ...(inState("blocked").length > 0 ? [`- Blocked: ${names(inState("blocked"))}`] : []),
    ...(stale.length > 0 ? [`- Stale evidence, verify again: ${names(stale)}`] : []),
    "",
    "## Last Verified Result",
    "",
    !verified ? "- None yet." : `- ${evidence?.timestamp ? describeAttempt({ ...evidence, id: verified.feature.id, result: "PASS" }) : `${verified.feature.id} — ${verified.evidence}`}`,
    "",
    "## This Session",
    "",
    ...((text === null ? null : splitFacts(text, notePath(latest)))?.facts ?? ["- See the note: it has no generated facts."]),
    "",
    "## Decisions",
    "",
    ...noteSection(text, DECISIONS_FIELD),
    "",
    "## Blockers / Risks",
    "",
    ...noteSection(text, RISK_FIELD),
    "",
    "## Recommended Next Step",
    "",
    ...noteSection(text, NEXT_FIELD),
    "",
  ].join("\n");
}

function handoffIsCurrent(sessions) {
  return existsSync(HANDOFF_FILE) && normalizeEol(readText(HANDOFF_FILE)) === normalizeEol(generatedHandoff(sessions));
}

function ensureHandoffCurrent(sessions) {
  const note = sessions.length > 0 ? notePath(sessions.at(-1)) : "a session note";
  if (existsSync(HANDOFF_FILE) && !readText(HANDOFF_FILE).includes(HANDOFF_MARK)) {
    fail(`${HANDOFF_FILE} was written by hand, but the manifest's singleNote generates it. Move what the next session needs into ${note}, run git restore ${HANDOFF_FILE}, then ${PROGRESS_UPDATE}`);
  }
  if (!handoffIsCurrent(sessions)) {
    fail(`${HANDOFF_FILE} does not match the feature state and ${note}: it was edited by hand or is out of date. Write in the note, then run ${PROGRESS_UPDATE}`);
  }
  pass(`${HANDOFF_FILE} is generated from ${note}`);
}

// A hand-written handoff must never win over a newer note. By commit order, because several
// sessions can close on one day; by date only when neither commit comes after the other.
function handoffOlderThan(session) {
  const handoff = gitCapture(["log", "-1", "--format=%H", "--", HANDOFF_FILE]);
  if (!handoff || gitCapture(["status", "--porcelain", "--", HANDOFF_FILE])) return false;
  const note = noteCommit(session);
  if (!note) return true;
  if (note === handoff) return false;
  const comesBefore = (a, b) => spawnSync("git", ["merge-base", "--is-ancestor", a, b]).status === 0;
  if (comesBefore(handoff, note)) return true;
  if (comesBefore(note, handoff)) return false;
  const time = (commit) => Number(gitCapture(["log", "-1", "--format=%ct", commit]));
  return time(handoff) < time(note);
}

// clean-check, with singleNote: the latest note answers its fields, and some note names the last
// feature that passed the gate. A session that wrote no note is caught only when no earlier note
// names its feature, as one that left it active or as the next step does (D-084).
function checkSingleNote(sessions, check) {
  console.log("");
  console.log("--- Session Note ---");
  const latest = sessions.at(-1);
  if (latest) {
    const file = notePath(latest);
    const text = readText(file);
    // A note in an earlier format is judged on the fields it has.
    const expected = splitFacts(text, file) ? SINGLE_NOTE_FIELDS : SINGLE_NOTE_FIELDS.filter((label) => noteText(text, label));
    const blank = expected.filter((label) => {
      const value = noteField(text, label);
      return !value || (label === NEXT_FIELD && /^none\.?$/i.test(value));
    });
    check(
      blank.length === 0,
      `${file} fills in what only this session knows`,
      `${file} leaves blank: ${blank.join(", ")}. Write each one, or none where there is nothing to say (the next step always needs an answer), then run ${PROGRESS_UPDATE}.`,
    );
  }
  const { features } = existsSync("feature_list.json") ? loadFeaturesWithState() : { features: [] };
  const verified = latestFeatureEvidence(features.filter((feature) => getFeatureState(feature) === "passing" && parseEvidence(feature)));
  if (!verified) return;
  const { id } = verified.feature;
  const named = [...sessions].reverse().some((session) => readText(notePath(session)).split(/[^\w.-]+/).some((word) => word.replace(/\.+$/, "") === id));
  check(
    named,
    `A session note names ${id}, the last feature that passed the gate`,
    `${id} passed the gate (${parseEvidence(verified.feature).commit}) but no note under progress/ names it. Start this session's note: node scripts/framework-check.mjs progress-new "<title>".`,
  );
}

// Validate one dated file per session and make the dashboard an exact rendering
// of feature shards plus the session files, so neither source can silently drift.
function ensureProgressLog() {
  const quality = qualityDocument();
  if (quality) {
    if (!quality.isCurrent) fail(QUALITY_STALE);
    pass(QUALITY_CURRENT);
  }
  const singleNote = singleNoteMode();
  const progressFile = ["PROGRESS.md", "progress.md", "claude-progress.md"].find(existsSync);
  if (!progressFile) {
    return;
  }
  const sessions = progressSessions();
  const current = readText(progressFile);
  const expected = replaceGeneratedProgress(current, progressFile);
  // A checkout that writes CRLF (Git for Windows, no .gitattributes) is not a stale dashboard.
  if (normalizeEol(current) !== normalizeEol(expected)) {
    fail(`${progressFile} is out of date; run "node scripts/framework-check.mjs progress-update"`);
  }
  pass(`Progress dashboard is current (${sessions.length} session${sessions.length === 1 ? "" : "s"})`);
  ensureMistakesCaught(sessions);
  ensureSkillsUsed(sessions);
  if (singleNote) ensureHandoffCurrent(sessions);
}

// ---- The quality document's generated block (feat-082, D-085) --------------
// The features that passed the gate last, written by progress-update between two marks. The marks
// turn it on: a document without them is never written to and keeps the hand-written line per
// feature. Everything it says comes from tracked files, so every clone renders the same block.

const QUALITY_FILE = "docs/quality-document.md";
const QUALITY_START = "<!-- BEGIN GENERATED VERIFIED FEATURES -->";
const QUALITY_END = "<!-- END GENERATED VERIFIED FEATURES -->";
const QUALITY_FEATURES = 10;
const QUALITY_CURRENT = `${QUALITY_FILE} lists the features that passed the gate, up to the last ${QUALITY_FEATURES}`;
const QUALITY_STALE = `${QUALITY_FILE}: the generated list of verified features does not match the feature state and its reviews: it was edited by hand or is out of date. Write outside its marks, then run ${PROGRESS_UPDATE}`;

function verifiedFeatureLines() {
  const { features } = existsSync("feature_list.json") ? loadFeaturesWithState() : { features: [] };
  const verified = featuresByEvidence(features.filter((feature) => getFeatureState(feature) === "passing")).slice(0, QUALITY_FEATURES);
  if (verified.length === 0) return ["- No feature has passed the gate yet."];
  return verified.map(({ feature, evidence }) => {
    const id = `${feature.id} — ${feature.name}:`;
    const record = parseEvidence(feature);
    return `- ${record?.timestamp ? describeAttempt({ ...record, id, result: "PASS" }, reviewFindings(feature.id, ": no findings")) : `${id} ${evidence}`}`;
  });
}

// The document as progress-update would leave it. null when it is missing or has no marks.
function qualityDocument() {
  if (!existsSync(QUALITY_FILE)) return null;
  const text = readText(QUALITY_FILE);
  const parts = splitMarks(text, QUALITY_FILE, QUALITY_START, QUALITY_END, "list of verified features");
  if (!parts) return null;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const updated = [`${parts.before}${QUALITY_START}`, ...verifiedFeatureLines(), `${QUALITY_END}${parts.after}`].join(eol);
  return { updated, isCurrent: normalizeEol(updated) === normalizeEol(text) };
}

// What people wrote in the document: its text with nothing between the marks.
function withoutQualityBlock(text) {
  const start = text.indexOf(QUALITY_START);
  const end = text.indexOf(QUALITY_END);
  return normalizeEol(start === -1 || end < start ? text : `${text.slice(0, start + QUALITY_START.length)}${text.slice(end)}`);
}

// The rows of the table whose first column is Module, without the spacing of its cells. null when
// the document has none.
function ratingsTable(text) {
  const lines = normalizeEol(text).split("\n").map((line) => line.trim());
  const start = lines.findIndex((line) => /^\|\s*Module\s*\|/i.test(line));
  if (start === -1) return null;
  const end = lines.findIndex((line, index) => index > start && !line.startsWith("|"));
  return lines.slice(start, end === -1 ? lines.length : end)
    .filter((line) => !/^[|:\s-]+$/.test(line)) // the line under the header
    .map((line) => line.split("|").map((cell) => cell.trim()).join("|"))
    .join("\n");
}

// Rating the modules and scoring the rubric are periodic, so npm run sweep says how many features
// passed since the ratings last changed. It never guesses: what git cannot show is unknown.
function ratingsAge() {
  const unknown = (reason) => `Cannot tell how many features passed since the last rating: ${reason}`;
  if (!existsSync(QUALITY_FILE)) return unknown(`${QUALITY_FILE} is missing`);
  const ratings = ratingsTable(readText(QUALITY_FILE));
  if (ratings === null) return unknown(`${QUALITY_FILE} has no table whose first column is Module`);
  if (gitCapture(["rev-parse", "--verify", "--quiet", "HEAD"]) === null) return unknown("no git history here");
  const ratingsAt = (commit) => {
    const text = gitCapture(["show", `${commit}:./${QUALITY_FILE}`]);
    return text === null ? null : ratingsTable(text);
  };
  const since = (ids, when) => `${ids.length} feature${ids.length === 1 ? "" : "s"} passed the gate since the ratings in ${QUALITY_FILE} last changed (${when})${ids.length > 0 ? `: ${listed(ids)}` : ""}`;
  if (ratingsAt("HEAD") !== ratings) return since([], "not committed yet");
  // Only commits that changed a line with a table cell; the parent says whether it was this table.
  const commit = gitLines("log", "-G[|]", "--format=%H", "--", QUALITY_FILE).find((hash) => ratingsAt(hash) !== ratingsAt(`${hash}^`));
  if (!commit || ratingsAt(commit) !== ratings) return unknown(`git does not show which commit last changed the ratings in ${QUALITY_FILE}`);
  if (isShallowEdge(commit)) return unknown("this shallow clone does not reach the commit that last changed the ratings");
  const touched = featuresTouchedSince(commit);
  const { features } = existsSync("feature_list.json") ? loadFeaturesWithState() : { features: [] };
  // A shard also changes without a new pass, so its evidence is compared with the one it had then.
  const evidenceThen = (id) => {
    try {
      return JSON.parse(gitCapture(["show", `${commit}:./${featureStateDir}/${id}.json`])).evidence;
    } catch {
      return null;
    }
  };
  const passed = features.filter((feature) => getFeatureState(feature) === "passing" && touched.has(feature.id) && feature.evidence !== evidenceThen(feature.id));
  return since(passed.map((feature) => feature.id), gitCapture(["log", "-1", "--format=%h, %cs", commit]));
}

// Every skill a session note says it used must be a skill folder under skills/ (feat-059,
// D-069), so npm run skill-usage counts real skills. Notes without the line are older notes;
// a blank value is a note still being written.
function ensureSkillsUsed(sessions) {
  const known = new Set(skillNames("."));
  const problems = [];
  let checked = 0;
  for (const session of sessions) {
    const used = skillsUsedIn(readText(path.join("progress", session.filename)));
    if (used === null) continue;
    checked += 1;
    for (const name of used) {
      if (!known.has(name)) problems.push(`progress/${session.filename}: Skills used names ${name}, which is not a skill folder under skills/ (write the folder name, or none)`);
    }
  }
  if (problems.length > 0) fail(problems.join("\n       "));
  if (checked > 0) pass(`Session notes name only existing skills under Skills used (${checked} note${checked === 1 ? "" : "s"})`);
}

// AGENTS.md without its HTML comments: what is commented out is not an instruction.
function agentsText() {
  return normalizeEol(readText("AGENTS.md")).replace(/<!--[\s\S]*?-->/g, "");
}

// AGENTS.md is how agents learn to load skills through the recording command (feat-060).
function ensureAgentsLoadSkillsByCommand() {
  if (!existsSync("AGENTS.md") || !existsSync("skills")) return;
  if (!/npm run skill(?![\w-])/.test(agentsText())) {
    fail("AGENTS.md must tell agents to load skills with npm run skill -- <name> (feat-060)");
  }
  pass("AGENTS.md tells agents to load skills with npm run skill");
}

// AGENTS.md's Startup Workflow is the only reading list; the entry files lead to it. They used
// to list files themselves and sent agents to all of feature_list.json, which the brief replaced
// (D-048). Checked only where they ship from: an adopter may keep its own CLAUDE.md (feat-076).
function ensureEntryFiles() {
  if (!isFrameworkRepository()) return;
  const problems = [];
  if (!/^@AGENTS\.md\r?$/m.test(readText("CLAUDE.md"))) problems.push("CLAUDE.md must import AGENTS.md with a line @AGENTS.md");
  for (const file of ENTRY_FILES) {
    for (const name of ["feature_list.json", "PROGRESS.md"]) {
      if (readText(file).includes(name)) problems.push(`${file} must not list ${name} — AGENTS.md's Startup Workflow is the only reading list`);
    }
  }
  if (problems.length > 0) fail(problems.join("\n       "));
  pass("Entry files lead to AGENTS.md, the only reading list");
}

function hasSkill(name) {
  return existsSync(path.join("skills", name, "SKILL.md"));
}

// AGENTS.md's text under a "## " heading; "" when it has no such section.
function agentsSection(heading) {
  return agentsText().split(/\n## /).find((part) => part.startsWith(`${heading}\n`)) ?? "";
}

// The skills a list entry or table row starts with, after an optional label: "- Before a feature:
// `shape`, `clarify`", "1. `shape` — when ...", "| `shape` | when |".
const SKILL_ENTRY = /^\s*(?:[-*+]|\d+[.)]|\|)\s+(?:[^`\n:]*:\s*)?((?:`[a-z][\w-]*`(?:,\s*|\s+and\s+)?)+)(?=\s*(?:$|[—–|:.(-]))/gm;

// AGENTS.md names every shipped skill under "## Skills", so an agent knows what it can load. When
// to use each one is the skill's own description, which `npm run skill` and Claude Code's native
// list already print (feat-080, D-083). Project skills an adopter adds are not required there,
// but a name listed there must be a skill folder.
function ensureAgentsNamesSkills() {
  if (!existsSync("AGENTS.md") || !existsSync("skills") || !existsSync(".harness/manifest.json")) return;
  const shipped = readJson(".harness/manifest.json").shippedSkills;
  if (!Array.isArray(shipped)) return;
  const section = agentsSection("Skills");
  const names = (text) => [...text.matchAll(/`([a-z][\w-]*)`/g)].map((match) => match[1]);
  const named = new Set(names(section));
  const listed = new Set([...section.matchAll(SKILL_ENTRY)].flatMap((match) => names(match[1])));
  const problems = [
    ...[...listed].filter((name) => !hasSkill(name)).map((name) => `AGENTS.md skills list names ${name}, which is not a skill folder under skills/`),
    ...shipped.filter((name) => hasSkill(name) && !named.has(name)).map((name) => `AGENTS.md skills list must name the ${name} skill, as \`${name}\``),
  ];
  if (problems.length > 0) fail(problems.join("\n       "));
  pass(`AGENTS.md names each shipped skill (${shipped.length} skills)`);
}

// The rules AGENTS.md may never lose, each with the section it belongs to and what proves it is
// there (feat-080, D-083). They are checked in lint because AGENTS.md is documentation to
// `npm run check`, which runs only lint for a docs-only change. It checks that each rule is
// present; whether its wording still says the right thing is for review.
const AGENTS_SAFEGUARDS = [
  ["Startup Workflow", "confirm the working directory and read this file", /`pwd` and read this file completely/],
  ["Startup Workflow", "read docs/STANDARDS.md", /Read `docs\/STANDARDS\.md` at every session start/],
  ["Startup Workflow", "run ./init.sh", /Run `\.\/init\.sh`/],
  ["Startup Workflow", "follow the session brief", /Follow the session brief/],
  ["Startup Workflow", "know the skills", /does not already list this repository's skills, run `npm run skill`/],
  ["Startup Workflow", "check for parallel work", /`npm run lane-suggest`[^\n]*to a human/],
  ["Startup Workflow", "review recent commits", /`git log --oneline/],
  ["Working Rules", "a human approves scope", /A human approves scope/],
  ["Working Rules", "clarify before activating", /npm run clarify[^\n]*npm run activate/],
  ["Working Rules", "WIP=1", /WIP=1[^\n]*one active feature/],
  ["Working Rules", "parallel lanes need human approval", /Parallel lanes need human approval/],
  ["Working Rules", "the declared behavior is the spec", /The declared behavior is the spec/],
  ["Working Rules", "independent review before the gate", /npm run review[^\n]*did not write the change[^\n]*Only a person uses `--skip-review`/],
  ["Constraints", "MUST run the check before every commit", /\*\*MUST\*\* run `npm run check` before every commit/],
  ["Constraints", "MUST NOT mark passing manually", /\*\*MUST NOT\*\* mark a feature as `passing` manually/],
  ["Constraints", "MUST commit before verify-feature", /\*\*MUST\*\* commit [^\n]*before `verify-feature`/],
  ["Constraints", "MUST NOT skip verification layers", /\*\*MUST NOT\*\* skip verification layers/],
  ["Constraints", "MUST write the session note", /\*\*MUST\*\* add session notes under `progress\/`/],
  ["Constraints", "MUST update README.md", /\*\*MUST\*\* update `README\.md` after a feature passes/],
  ["Constraints", "MUST fit a feature in one session", /\*\*MUST\*\* keep features completable in a single session/],
  ["Constraints", "MUST clean up at session end", /\*\*MUST\*\* clean up at every session end/],
  ["Verification", "the layer order", /lint, check-arch, typecheck, test, build, e2e, verify-all, quality/],
  ["Verification", "SKIP is not verified", /PASS counts as verified, SKIP does not/],
  ["Verification", "when a feature is done", /A feature is done only when/],
  ["State Files", "files are the source of truth", /source of truth/],
  ["Autonomy", "autonomy: merge", /\*\*merge\*\*/],
  ["Autonomy", "never merge by hand past a red check", /Never merge by hand/],
  ["Autonomy", "autonomy: continue", /\*\*continue\*\*/],
  ["Autonomy", "autonomy: freshSessionPerFeature", /\*\*freshSessionPerFeature\*\*[^\n]*cannot, stop and report the prompt/],
  ["Autonomy", "autonomy: new scope needs a person", /New scope always needs a person/],
  ["Autonomy", "autonomy: only a person starts run-plan", /Only a person starts `npm run run-plan`/],
  ["Boundaries and Escalation", "ask when a requirement is unclear", /Requirement unclear[^\n]*then ask/],
  ["Boundaries and Escalation", "escalate a repeated failure", /same failure twice[^\n]*ask a human/],
  ["End of Session", "end the session with session-handoff and clean-check", /`session-handoff`[^\n]*npm run clean-check/],
  ["End of Session", "stop when context runs low", /running low on context/],
];

// Only where AGENTS.md ships from: an adopter may keep its own.
function ensureAgentsSafeguards() {
  if (!isFrameworkRepository()) return;
  const safeguards = [...AGENTS_SAFEGUARDS, ...AUTONOMY_STOPS.map((stop) => ["Autonomy", `autonomy: stop for ${stop}`, new RegExp(`\\*\\*stopFor\\*\\*[^\\n]*\`${stop}\``)])];
  const missing = safeguards.filter(([section, , pattern]) => !pattern.test(agentsSection(section)));
  if (missing.length > 0) fail(`AGENTS.md is missing mandatory safeguards:\n       ${missing.map(([section, name]) => `${name} (## ${section})`).join("\n       ")}`);
  pass(`AGENTS.md keeps its mandatory safeguards (${safeguards.length})`);
}

// Folders git ignores that the harness fills as it runs; the manifest's instance folders are the
// tracked ones. AGENTS.md may name a path in either before it exists.
const RUNTIME_DIRS = [".harness/logs/", ".harness/traces/", ".harness/backups/"];
// A file name on its own in backticks. Not .js, because product names (Next.js) look the same, nor
// a name that starts with "." or "_", which reads as a suffix (.d.ts, _test.go).
const BARE_FILE = /^[a-z0-9][\w.-]*\.(?:md|jsonc?|sh|ps1|ya?ml|toml|mjs|cjs|tsx?|jsx|py|go|rs)$/i;

// AGENTS.md sends agents to commands, skills and files for detail, so each one it names must exist
// (feat-080, D-083). A path outside the repository (../) cannot be checked from here.
function ensureAgentsReferences() {
  if (!existsSync("AGENTS.md")) return;
  const manifest = existsSync(".harness/manifest.json") ? readJson(".harness/manifest.json") : {};
  const later = [...RUNTIME_DIRS, ...(manifest.instance ?? []).filter((entry) => entry.endsWith("/"))];
  const exists = (file) => existsSync(file) || file.startsWith("../") || later.some((dir) => `${file.replace(/^\.\//, "")}/`.startsWith(dir));
  // A bare name may stand for a file in a subfolder (SKILL.md).
  const files = (gitCapture(["ls-files", "--cached", "--others", "--exclude-standard"]) ?? "").split(/\r?\n/);
  const basenames = new Set(files.map((file) => path.posix.basename(file)));
  // The runner's modes are the cases of its own switch.
  const modes = new Set([...readFileSync(fileURLToPath(import.meta.url), "utf8").matchAll(/^  case "([\w:-]+)":/gm)].map((match) => match[1]));

  const markdown = scanMarkdown(readText("AGENTS.md"));
  const broken = brokenReferences(markdown, { ...commandNames(), exists, fencedPaths: true });
  const missingCommand = broken.some(([, message]) => / names a (script|target) /.test(message));
  const skill = (index, name) => {
    if (!hasSkill(name)) broken.push([index, `\`${name}\` is not a skill folder under skills/`]);
  };
  for (const [index, snippet] of markdown.code) {
    if (BARE_FILE.test(snippet) && !README_PLACEHOLDER.test(snippet) && !existsSync(snippet) && !basenames.has(snippet)) broken.push([index, `\`${snippet}\` does not exist in the repository`]);
    for (const [, name] of snippet.matchAll(/(?:npm run skill -- |make skill NAME=)([a-z][\w-]*)/g)) skill(index, name);
    for (const [named, name] of snippet.matchAll(/framework-check\.mjs ([a-z][\w:-]*)/g)) {
      if (!modes.has(name)) broken.push([index, `"${named}" names a mode the runner does not have`]);
    }
  }
  for (const [index, line] of markdown.prose) {
    for (const [, list] of line.matchAll(/((?:`[a-z][\w-]*`(?:, and |, or |, | and | or )?)+) skills?\b/g)) {
      for (const [, name] of list.matchAll(/`([^`]+)`/g)) skill(index, name);
    }
  }
  if (broken.length > 0) {
    const problems = broken.sort((a, b) => a[0] - b[0]).map(([index, message]) => `AGENTS.md:${index + 1}: ${message}`);
    if (missingCommand) problems.push("a harness command this project lacks is added by node <framework checkout>/scripts/harness-upgrade.mjs <dir> --scripts-only");
    fail(problems.join("\n       "));
  }
  pass("AGENTS.md names only commands, skills and files that exist");
}

// ---- Skills load through a harness command that records each use (feat-060, D-070) ----
// Running a shell command is the one behavior every agent the harness supports shares, so
// `npm run skill -- <name>` is how a skill is loaded: it prints SKILL.md unchanged and appends a
// line to a local, uncommitted log. progress-new turns the session's loads into the note's
// Skills used line, and clean-check warns when the latest note leaves one out.

const SKILL_LOG = ".harness/logs/skill-usage.jsonl";

function skillDescription(name) {
  return skillDescriptionIn(".", name);
}

// ---- Claude Code native skill wrappers (feat-071, D-078) ----
// .claude/skills/<name>/SKILL.md for every skill under skills/, written by skills-sync (see
// scripts/skill-wrappers.mjs). Lint fails while one is missing, stale or extra.

const WRAPPER_PROBLEM = {
  add: "is missing",
  update: "is stale (its skill's name or description changed)",
  remove: "is extra (no skill folder under skills/ has its name)",
};

function skillWrapperPlan() {
  return planSkillWrappers(".", skillNames("."), { prune: true });
}

function clashMessage(item) {
  return `${item.file} was not written by npm run skills-sync but has the name of skills/${item.name}: rename one of them`;
}

function ensureSkillWrappers() {
  const plan = skillWrapperPlan();
  if (plan.length > 0) {
    fail(plan.map((item) => (item.action === "clash" ? clashMessage(item) : `${item.file} ${WRAPPER_PROBLEM[item.action]}: run npm run skills-sync`)).join("\n       "));
  }
  pass(`Claude Code skill wrappers in .claude/skills/ match skills/ (${skillNames(".").length} skills)`);
}

function syncSkillWrappers() {
  const plan = skillWrapperPlan();
  applySkillWrappers(".", plan);
  const verbs = { add: "wrote", update: "updated", remove: "removed" };
  for (const item of plan) if (item.action !== "clash") console.log(`  ${verbs[item.action]} ${item.file}`);
  const clashes = plan.filter((item) => item.action === "clash");
  if (clashes.length > 0) fail(clashes.map(clashMessage).join("\n       "));
  pass(`Claude Code skill wrappers in .claude/skills/ match skills/ (${plan.length} changed)`);
}

function printSkillList(stream) {
  for (const name of skillNames(".")) stream(`  ${name} — ${skillDescription(name)}`);
}

function readSkillLog() {
  if (!existsSync(SKILL_LOG)) return [];
  return readText(SKILL_LOG)
    .split(/\r?\n/)
    .filter(Boolean)
    .flatMap((line) => {
      try {
        const entry = JSON.parse(line);
        return entry && typeof entry === "object" ? [entry] : [];
      } catch {
        return [];
      }
    });
}

function appendSkillLog(entry) {
  try {
    mkdirSync(path.dirname(SKILL_LOG), { recursive: true });
    // The folder ignores itself, as verificationLogDir makes it, so the log is never committed
    // even in a clone where no gate has run yet.
    if (!existsSync(".harness/logs/.gitignore")) writeFileSync(".harness/logs/.gitignore", `*${EOL}`, "utf8");
    writeFileSync(SKILL_LOG, `${JSON.stringify(entry)}${EOL}`, { encoding: "utf8", flag: "a" });
  } catch (error) {
    console.error(`WARN: could not record in ${SKILL_LOG}: ${error.message}`);
  }
}

function loadSkill(name) {
  const known = skillNames(".");
  if (!name) {
    console.log("Skills (load one with npm run skill -- <name>):");
    printSkillList((line) => console.log(line));
    return;
  }
  if (!known.includes(name)) {
    console.error(`FAIL: no skill named ${name}. Available skills:`);
    printSkillList((line) => console.error(line));
    process.exit(1);
  }
  process.stdout.write(readFileSync(path.join("skills", name, "SKILL.md")));
  let feature = null;
  if (existsSync("feature_list.json")) {
    try {
      feature = loadFeaturesWithState().features.find((item) => getFeatureState(item) === "active")?.id ?? null;
    } catch {
      feature = null;
    }
  }
  appendSkillLog({ at: new Date().toISOString(), skill: name, branch: getCurrentBranch() || null, feature });
}

// Distinct skills loaded after the boundary entry at index `after` (-1: from the start).
function skillsLoadedAfter(log, after) {
  return [...new Set(log.slice(after + 1).filter((entry) => typeof entry.skill === "string").map((entry) => entry.skill))];
}

function lastBoundaryIndex(log, before = log.length) {
  for (let index = before - 1; index >= 0; index -= 1) {
    if (typeof log[index].note === "string") return index;
  }
  return -1;
}

// The Skills used value for a note progress-new is creating, and its boundary in the log.
function sessionSkillsForNewNote(notePath) {
  const log = readSkillLog();
  const loaded = skillsLoadedAfter(log, lastBoundaryIndex(log));
  appendSkillLog({ at: new Date().toISOString(), note: notePath });
  return loaded.length > 0 ? loaded.join(", ") : "none";
}

// Skills the log recorded in the session of an existing note.
function skillsLoadedForNote(notePath) {
  const log = readSkillLog();
  const own = log.findIndex((entry) => entry.note === notePath);
  return skillsLoadedAfter(log, own === -1 ? lastBoundaryIndex(log) : lastBoundaryIndex(log, own));
}

// clean-check: skills the log recorded in the latest note's session that its Skills used omits.
function warnUnlistedSkills(latest) {
  if (!latest) return;
  const used = skillsUsedIn(readText(path.join("progress", latest.filename)));
  if (used === null) return;
  const missing = skillsLoadedForNote(`progress/${latest.filename}`).filter((name) => !used.includes(name));
  if (missing.length > 0) {
    console.log(`  [WARN] progress/${latest.filename} Skills used leaves out skills loaded this session: ${missing.join(", ")}`);
  }
}

// ---- What starting a session costs, and its cap (feat-069) ----
// An estimate of the tokens an agent reads before its first change, following AGENTS.md's
// startup steps: AGENTS.md, the entry file, project standards, the session brief, the
// latest session note and the skills list. About four characters per token, CRLF counted as LF
// so every platform measures the same. Each part rounds up on its own and the total is their
// sum, so the printed numbers always add up.

const ENTRY_FILES = ["CLAUDE.md", "GEMINI.md", "codex.md"];
const CHARS_PER_TOKEN = 4;

function startupParts() {
  const textOf = (file) => (existsSync(file) ? normalizeEol(readText(file)) : "");
  const agents = textOf("AGENTS.md");
  // An agent reads one entry file; the largest shim that sends it to AGENTS.md is the worst case.
  // One with AGENTS.md's own text (a symlink or a copy) is AGENTS.md, already counted.
  const entry = ENTRY_FILES.map((file) => ({ file, text: textOf(file) }))
    .filter(({ text }) => text.includes("AGENTS.md") && text !== agents)
    .sort((a, b) => b.text.length - a.text.length)[0];
  const latest = progressSessions().at(-1);
  const skillLines = [];
  printSkillList((line) => skillLines.push(line));
  const parts = [
    { label: "AGENTS.md", text: agents },
    { label: `entry file (${entry ? entry.file : "none"})`, text: entry?.text ?? "" },
    { label: "docs/STANDARDS.md", text: textOf("docs/STANDARDS.md") },
    { label: "session brief (node scripts/framework-check.mjs brief)", text: sessionBrief({ lookupPullRequest: false }) },
    { label: `latest session note (${latest ? `progress/${latest.filename}` : "none"})`, text: latest ? textOf(path.join("progress", latest.filename)) : "" },
    { label: `skills list (${skillLines.length} skills)`, text: skillLines.join(EOL) },
  ];
  return parts.map(({ label, text }) => ({ label, chars: text.length, tokens: Math.ceil(text.length / CHARS_PER_TOKEN) }));
}

function startupTokenBudget() {
  if (!existsSync(".harness/manifest.json")) return null;
  const manifest = readJson(".harness/manifest.json");
  if (!("startupTokenBudget" in manifest)) return null;
  if (!Number.isInteger(manifest.startupTokenBudget) || manifest.startupTokenBudget < 1) {
    fail("manifest startupTokenBudget must be a positive integer");
  }
  return manifest.startupTokenBudget;
}

function printContextCost() {
  const parts = startupParts();
  const total = parts.reduce((sum, part) => sum + part.tokens, 0);
  const width = Math.max(...parts.map((part) => part.label.length));
  console.log(`=== Starting a session: about ${CHARS_PER_TOKEN} characters per token ===`);
  for (const part of parts) {
    console.log(`  ${part.label.padEnd(width)}  ${String(part.chars).padStart(7)} chars  ${String(part.tokens).padStart(6)} tokens`);
  }
  console.log(`Total: ${total} tokens`);
  const budget = startupTokenBudget();
  if (budget !== null) console.log(`Budget: ${budget} tokens (startupTokenBudget in .harness/manifest.json) — ${total > budget ? "over; npm run lint fails" : "within"}`);
}

function ensureStartupTokenBudget() {
  const budget = startupTokenBudget();
  if (budget === null) return;
  const parts = startupParts();
  const total = parts.reduce((sum, part) => sum + part.tokens, 0);
  if (total > budget) {
    const largest = [...parts].sort((a, b) => b.tokens - a.tokens).slice(0, 3);
    fail(`starting a session reads about ${total} tokens, over startupTokenBudget ${budget} in .harness/manifest.json; largest parts: ${largest.map((part) => `${part.label} ${part.tokens}`).join(", ")} (npm run context-cost lists every part)`);
  }
  pass(`Starting a session reads about ${total} tokens, within startupTokenBudget ${budget}`);
}

// Every mistake caught in a session must become a check, or say why it cannot (feat-042,
// D-053): "- Mistakes caught: none", or one entry per mistake, inline or as nested bullets,
// each "<mistake> → test: <name> | lint: <check> | rule: <arch rule id> | no check possible:
// <reason>", the nearest check first (feat-082). Notes are checked from the first one that has the
// section, so a project's older notes never fail; from there on, every note needs it.
const MISTAKE_FORMS = "test: <name>, lint: <check>, rule: <arch rule id>, or no check possible: <reason>";

function mistakesCaughtEntries(text) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => line.startsWith("- Mistakes caught:"));
  if (start === -1) return null;
  const entries = [];
  const inline = lines[start].slice("- Mistakes caught:".length).trim();
  if (inline) entries.push(inline);
  for (let i = start + 1; i < lines.length && /^\s+- /.test(lines[i]); i += 1) {
    entries.push(lines[i].trim().slice(2).trim());
  }
  return entries;
}

function mistakeEntryProblem(entry, ruleIds) {
  const match = entry.match(/(?:→|->)\s*(rule|test|lint|no check possible):\s*(.*)$/i);
  if (!match || !match[2].trim()) return `"${entry}" does not say what it became (${MISTAKE_FORMS})`;
  const [, kind, value] = match;
  if (kind.toLowerCase() === "rule" && !ruleIds.has(value.trim())) {
    return `"${entry}" names rule ${value.trim()}, which is not in .harness/arch-rules.json`;
  }
  return null;
}

function ensureMistakesCaught(sessions) {
  const ruleIds = new Set((existsSync(".harness/arch-rules.json") ? readJson(".harness/arch-rules.json").rules ?? [] : []).map((rule) => rule.id));
  const problems = [];
  let started = false;
  for (const session of sessions) {
    const entries = mistakesCaughtEntries(readText(path.join("progress", session.filename)));
    if (entries === null) {
      if (started) problems.push(`progress/${session.filename} has no "- Mistakes caught:" line`);
      continue;
    }
    started = true;
    // A blank section is a note still being written: progress-new's skeleton must pass lint
    // (feat-036). clean-check fails on a blank one at session end.
    if (entries.length === 0) continue;
    if (entries.length === 1 && /^none\.?$/i.test(entries[0])) continue;
    for (const entry of entries) {
      const problem = mistakeEntryProblem(entry, ruleIds);
      if (problem) problems.push(`progress/${session.filename}: ${problem}`);
    }
  }
  if (problems.length > 0) fail(problems.join("\n       "));
  if (started) pass("Session notes record what each caught mistake became");
}

function normalizeEol(text) {
  return text.replace(/\r\n/g, "\n");
}

// The manifest is the single source of truth for a doc's own template (its {from, to}
// entry) — never a second, hardcoded "templates/X.md" path that could drift from it.
function templateSourceFor(to) {
  const manifest = readJson(".harness/manifest.json");
  for (const entry of manifest?.templates ?? []) {
    if (typeof entry === "string" || entry.keep) continue;
    if (entry.to === to) return entry.from;
  }
  return null;
}

function ensureNoPlaceholders({ warnOnly = false } = {}) {
  const problems = [];
  if (!isFrameworkRepository() && existsSync("package.json")) {
    const description = readJson("package.json").description;
    if (description === FRAMEWORK_PACKAGE_DESCRIPTION) {
      problems.push("package.json description is still the framework's description — fill it in for this project");
    }
  }
  for (const doc of PLACEHOLDER_DOCS) {
    if (!existsSync(doc)) {
      problems.push(`${doc} is missing — copy the skeleton from templates/ and fill it in for this project`);
      continue;
    }
    const from = templateSourceFor(doc);
    if (!from || !existsSync(from)) continue;
    if (withoutQualityBlock(readText(doc)) === withoutQualityBlock(readText(from))) {
      problems.push(`${doc} is unchanged from its template (${from}) — fill it in with this project's own content`);
    }
  }
  if (problems.length === 0) return;
  if (warnOnly) {
    for (const problem of problems) {
      console.log(`[WARN] ${problem}`);
    }
    return;
  }
  fail(problems.join("\n       "));
}

function ensureSkills() {
  if (!existsSync("skills")) {
    pass("No skills directory — skills are optional for this repository");
    return;
  }
  const entries = readdirSync("skills", { withFileTypes: true });
  const stray = entries.filter((entry) => !entry.isDirectory() && !isOsMetadata(entry.name));
  if (stray.length > 0) {
    fail(`skills/ must contain only skill folders, found: ${stray.map((entry) => entry.name).join(", ")}`);
  }
  const skillDirs = entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith("."));
  for (const dir of skillDirs) {
    const skillFile = path.join("skills", dir.name, "SKILL.md");
    if (!existsSync(skillFile)) {
      fail(`skill ${dir.name} is missing SKILL.md`);
    }
    const contents = normalizeEol(readText(skillFile));
    const frontmatter = contents.match(/^---\n([\s\S]*?)\n---/);
    if (!frontmatter) {
      fail(`skill ${dir.name} SKILL.md is missing YAML frontmatter`);
    }
    const nameMatch = frontmatter[1].match(/^name:\s*(.+)$/m);
    if (!nameMatch || !nameMatch[1].trim()) {
      fail(`skill ${dir.name} frontmatter is missing a name`);
    }
    if (nameMatch[1].trim() !== dir.name) {
      fail(`skill ${dir.name} frontmatter name (${nameMatch[1].trim()}) must match its folder`);
    }
    const descriptionMatch = frontmatter[1].match(/^description:\s*(.+)$/m);
    if (!descriptionMatch || !descriptionMatch[1].trim()) {
      fail(`skill ${dir.name} frontmatter is missing a description`);
    }
    // An agent opens a skill only when its one-line description matches the task in front of
    // it, so the description says when the skill is needed (feat-070, D-077).
    if (!/\bwhen\b/i.test(descriptionMatch[1])) {
      fail(`skill ${dir.name} description must say when to use the skill (contain the word "when"), e.g. "Use when ...": see the write-skill skill`);
    }
    if (!/^## When to Use/m.test(contents)) {
      fail(`skill ${dir.name} SKILL.md is missing a "## When to Use" section`);
    }
  }
  pass(`Skills validated (${skillDirs.length} skills)`);
}

function loadFeatures() {
  const data = readJson("feature_list.json");
  if (!Array.isArray(data.features)) {
    fail("feature_list.json must contain a top-level features array");
  }
  return data;
}

// ---- Sharded feature state (feat-011, D-017) ----------------------------
// feature_list.json holds declarations only (id, name, behavior, verification,
// dependencies, layers). The mutable fields — state, evidence — live one file
// per feature under .harness/state/<id>.json, so verify-feature and lane
// landings never rewrite the shared feature_list.json again: two lanes
// finishing two different features touch two different files and merge
// without conflict by construction.

const featureStateDir = ".harness/state";

// A feature id names its state file, so it must be a plain file name whatever the manifest's
// optional featureIdPattern says: "../x" escaped .harness/state, "a/b" crashed, and on Windows
// "feat:1" wrote an NTFS alternate data stream git never stores (#103).
const SAFE_FEATURE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function featureStatePath(featureId) {
  if (typeof featureId !== "string" || !SAFE_FEATURE_ID.test(featureId)) {
    fail(`feature id ${JSON.stringify(featureId)} is not a safe file name: use letters, digits, ".", "_" and "-", starting with a letter or digit`);
  }
  return path.join(featureStateDir, `${featureId}.json`);
}

// Missing shard = never touched = "planned" with no evidence yet.
function readFeatureState(featureId) {
  return readFeatureStateFrom(featureStatePath(featureId));
}

function readFeatureStateFrom(shardPath) {
  if (!existsSync(shardPath)) {
    return { state: "planned", evidence: "" };
  }
  let shard;
  try {
    shard = JSON.parse(readFileSync(shardPath, "utf8"));
  } catch {
    fail(`${shardPath} is not valid JSON — restore it from git (git checkout -- ${shardPath}) or fix it by hand`);
  }
  return {
    state: getFeatureState(shard) ?? "planned",
    evidence: typeof shard.evidence === "string" ? shard.evidence : "",
    ...("clarifications" in shard ? { clarifications: shard.clarifications } : {}),
  };
}

// Writes state and evidence; the feature's recorded clarifications (feat-054) are kept unless
// the caller passes new ones, so activate and verify-feature never drop the clarify record.
function writeFeatureState(featureId, { state, evidence, clarifications }) {
  mkdirSync(featureStateDir, { recursive: true });
  const kept = clarifications !== undefined ? clarifications : readFeatureState(featureId).clarifications;
  const shard = { state, evidence, ...(kept !== undefined ? { clarifications: kept } : {}) };
  writeFileAtomic(featureStatePath(featureId), `${JSON.stringify(shard, null, 2)}${EOL}`);
}

// Write a whole file or nothing: the content goes to a temporary file beside it, which then
// replaces the target in one rename. An interrupted in-place write left a truncated state shard
// or feature_list.json, losing the recorded state and breaking every command that reads it (#104).
function writeFileAtomic(file, content) {
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, content, "utf8");
  renameSync(tmp, file);
}

// The merged view every runtime consumer uses: declaration fields from
// feature_list.json overlaid with that feature's current shard (state,
// evidence). Kept separate from loadFeatures() because ensureFeatureShape
// needs the raw declaration to confirm it carries no leftover mutable field.
function loadFeaturesWithState() {
  const { features } = loadFeatures();
  return { features: features.map((feature) => ({ ...feature, ...readFeatureState(feature.id) })) };
}

function ensureFeatureShape() {
  const { features } = loadFeatures();
  const declaredIds = new Set();
  for (const feature of features) {
    if (!("id" in feature)) {
      fail("feature <unknown> is missing required key id");
    }
    featureStatePath(feature.id); // fails on an id that is not a safe file name (#103)
    declaredIds.add(feature.id);
    if (!("name" in feature) && !("title" in feature)) {
      fail(`feature ${feature.id} must define name or title`);
    }
    if (!("behavior" in feature) && !("user_visible_behavior" in feature)) {
      fail(`feature ${feature.id} must define behavior or user_visible_behavior`);
    }
    if (!("verification" in feature)) {
      fail(`feature ${feature.id} is missing required key verification`);
    }
    if ("state" in feature || "status" in feature || "evidence" in feature) {
      fail(
        `feature ${feature.id} declares mutable state in feature_list.json — state/evidence now live in .harness/state/${feature.id}.json (run node scripts/framework-check.mjs migrate-feature-state to move it)`,
      );
    }

    if ("dependencies" in feature && !Array.isArray(feature.dependencies)) {
      fail(`feature ${feature.id} dependencies must be an array`);
    }
    if ("readme" in feature && (typeof feature.readme !== "string" || !feature.readme.trim())) {
      fail(`feature ${feature.id} readme must be a non-empty reason why README.md needs no change (feat-051)`);
    }
    if (!Array.isArray(feature.layers) || feature.layers.length === 0) {
      fail(`feature ${feature.id} must define at least one verification layer`);
    }
    for (const layer of feature.layers) {
      if (!layer.label || !layer.cmd || !layer.repair) {
        fail(`feature ${feature.id} contains an incomplete verification layer`);
      }
      const { captures } = layer;
      if (captures !== undefined && (!Array.isArray(captures) || captures.length === 0 || !captures.every((glob) => typeof glob === "string" && glob.trim()))) {
        fail(`feature ${feature.id} layer "${layer.label}": captures must be a non-empty list of globs (for example ["test-results/**/*.png"])`);
      }
    }
  }
  ensureShardedStateShape(declaredIds);
}

function ensureShardedStateShape(declaredIds) {
  if (!existsSync(featureStateDir)) {
    return;
  }
  for (const entry of readdirSync(featureStateDir)) {
    if (!entry.endsWith(".json")) {
      continue;
    }
    const featureId = entry.slice(0, -".json".length);
    if (!declaredIds.has(featureId)) {
      fail(`${featureStateDir}/${entry} does not correspond to any feature declared in feature_list.json`);
    }
    let shard;
    try {
      shard = JSON.parse(readFileSync(path.join(featureStateDir, entry), "utf8"));
    } catch {
      fail(`${featureStateDir}/${entry} is not valid JSON`);
    }
    const lifecycle = getFeatureState(shard);
    if (!lifecycle) {
      fail(`${featureStateDir}/${entry} must define state or status`);
    }
    if (typeof shard.state === "string" && !allowedStates.has(shard.state)) {
      fail(`${featureStateDir}/${entry} has invalid state ${shard.state}`);
    }
    if (typeof shard.status === "string" && !allowedStatusValues.has(shard.status)) {
      fail(`${featureStateDir}/${entry} has invalid status ${shard.status}`);
    }
    if (typeof shard.evidence !== "string") {
      fail(`${featureStateDir}/${entry} evidence must be a string`);
    }
    if ("clarifications" in shard) {
      const problem = clarificationsProblem(shard.clarifications);
      if (problem) {
        fail(`${featureStateDir}/${entry} clarifications ${problem}`);
      }
    }
  }
}

// Dogfooding feedback Tier 1 item 2: every feature in one real adopter
// project (15 of them) was added via a one-off `node -e` script hand-building
// the JSON object — repetitive, and one typo away from a malformed
// feature_list.json. Appends a correctly-shaped, declaration-only stub
// (feat-011's schema — no inline state/evidence) with the standard 3-layer
// verification chain; options can configure these declaration fields while
// omitted behavior and verification retain their TODO defaults.
function parseAddFeatureArgs(args) {
  const options = { layers: [] };
  const nameParts = [];
  const seenOptions = new Set();
  const valueOptions = new Set(["--behavior", "--verification", "--depends", "--layer", "--readme"]);
  let parsingOptions = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!parsingOptions && !arg.startsWith("--")) {
      nameParts.push(arg);
      continue;
    }
    parsingOptions = true;
    if (!valueOptions.has(arg)) {
      fail(`unknown add-feature option ${arg}`);
    }
    const value = args[++i];
    if (!value?.trim() || value.startsWith("--")) {
      fail(`add-feature option ${arg} requires a value`);
    }
    if (arg === "--layer") {
      const separator = value.indexOf("=");
      if (separator < 1 || separator === value.length - 1) {
        fail('add-feature --layer must use "label=cmd"');
      }
      const label = value.slice(0, separator);
      options.layers.push({
        label,
        cmd: value.slice(separator + 1),
        repair: `Fix ${label} failures and rerun the layer command.`,
      });
      continue;
    }
    if (seenOptions.has(arg)) {
      fail(`add-feature option ${arg} may only be specified once`);
    }
    seenOptions.add(arg);
    if (arg === "--depends") {
      const dependencies = value.split(",").map((dependency) => dependency.trim());
      if (dependencies.some((dependency) => !dependency)) {
        fail("add-feature --depends requires comma-separated feature ids");
      }
      options.dependencies = dependencies;
    } else {
      options[arg.slice(2)] = value;
    }
  }
  return { name: nameParts.join(" "), options };
}

function validateFeatureId(featureId) {
  featureStatePath(featureId); // fails on an id that is not a safe file name (#103)
  if (!existsSync(".harness/manifest.json")) {
    return;
  }
  const manifest = readJson(".harness/manifest.json");
  if (manifest.featureIdPattern === undefined) {
    return;
  }
  if (typeof manifest.featureIdPattern !== "string") {
    fail(".harness/manifest.json featureIdPattern must be a regular expression string");
  }
  let pattern;
  try {
    pattern = new RegExp(manifest.featureIdPattern);
  } catch {
    fail(`.harness/manifest.json featureIdPattern is not a valid regular expression: ${manifest.featureIdPattern}`);
  }
  if (!pattern.test(featureId)) {
    fail(`feature id ${featureId} does not match manifest featureIdPattern ${manifest.featureIdPattern}`);
  }
}

// The default Layer 3 command: the project's own `check` script minus the `npm run lint` and
// `npm run test` steps that Layers 1 and 2 already ran, so a gate runs each check once
// (feat-038, D-049). Only a plain `&&` chain of `npm run` steps that contains both is reduced;
// anything else keeps `npm run check`, so a customised setup never loses a check.
function confirmationLayerCommand(extraLayers, packageJsonPath = "package.json") {
  let scripts;
  try {
    scripts = JSON.parse(readFileSync(packageJsonPath, "utf8")).scripts ?? {};
  } catch {
    return "npm run check";
  }
  // Since feat-056 the full chain lives in check-full and check is the scoping runner mode.
  const fallback = typeof scripts["check-full"] === "string" ? "npm run check-full" : "npm run check";
  const check = typeof scripts["check-full"] === "string" ? scripts["check-full"] : scripts.check;
  if (typeof check !== "string" || /\|\||;|\||[<>`$]/.test(check)) return fallback;
  const steps = check.split("&&").map((step) => step.trim());
  if (steps.some((step) => !/^npm run [\w:-]+$/.test(step))) return fallback;
  const already = new Set(["npm run lint", "npm run test"]);
  if (![...already].every((step) => steps.includes(step))) return fallback;
  // A dedicated e2e layer makes its own SKIP decisive. Keep one execution (D-049).
  if (extraLayers.some((layer) => layer.cmd === "npm run e2e")) already.add("npm run e2e");
  const rest = steps.filter((step) => !already.has(step));
  return rest.length > 0 ? rest.join(" && ") : fallback;
}

function addFeature(featureId, featureArgs) {
  const { name, options } = parseAddFeatureArgs(featureArgs);
  if (!featureId || !name.trim()) {
    fail("usage: node scripts/framework-check.mjs add-feature <id> <name> [--behavior <text>] [--verification <text>] [--depends a,b] [--layer label=cmd] [--readme <reason>]");
  }
  validateFeatureId(featureId);
  const data = loadFeatures();
  if (data.features.some((feature) => feature.id === featureId)) {
    fail(`feature ${featureId} already exists in feature_list.json`);
  }
  for (const dependency of options.dependencies ?? []) {
    if (!data.features.some((feature) => feature.id === dependency)) {
      fail(`feature ${featureId} depends on unknown feature ${dependency}`);
    }
  }
  data.features.push({
    id: featureId,
    name,
    behavior: options.behavior ?? "TODO: describe the single target behavior this feature implements.",
    verification: options.verification ?? "TODO: describe how completion is verified end-to-end.",
    dependencies: options.dependencies ?? [],
    ...(options.readme ? { readme: options.readme } : {}),
    layers: [
      { label: "Layer 1: Static checks", cmd: "npm run lint", repair: "Fix static-analysis issues and rerun the layer command." },
      { label: "Layer 2: Runtime tests", cmd: "npm run test", required: true, repair: "Connect product tests in package.json or install the stack's test tool, then rerun npm run test." },
      { label: "Layer 3: System confirmation", cmd: confirmationLayerCommand(options.layers), repair: "Resolve cross-layer issues and rerun full verification." },
      ...options.layers,
    ],
  });
  writeFileAtomic("feature_list.json", `${JSON.stringify(data, null, 2)}${EOL}`);
  pass(`Added ${featureId} to feature_list.json`);
  refreshProgressDashboard();
}

// ---- Clarify before activating (feat-054, D-064) ---------------------------
// Adapted from the clarify step of spec-driven development: before a feature is activated its
// declaration is read for ambiguity, every open question is answered from the repository or by
// the human, and the answers are recorded in the feature's state shard. The declaration itself
// is never rewritten here: an answer that changes what done means belongs in feature_list.json.

const CLARIFY_QUESTIONS = [
  "Which terms does the behavior use without defining them, and what does each one mean here?",
  "Which inputs and edge cases does the behavior not cover (empty, missing, duplicate, very large, other platforms)?",
  "What happens on each error case: what is reported, and what is left unchanged?",
  "Which files and docs will the change touch, and which must stay untouched?",
  "Is every sentence of the behavior checked by something the verification names?",
  "Will a user see the change in README.md? If not, does the declaration give the reason (\"readme\")? A new npm script or Make target is documented either way.",
];

const VAGUE_WORDS = /\b(etc|appropriately|properly|as needed|should handle|tbd|todo)\b/gi;
const NAMES_A_CHECK = /\btests?\b|\bnpm\b|\bpnpm\b|\byarn\b|\bmake\b|\bnode\b|\bcommand\b|`/i;
const COMMON_WORDS = new Set(["feature", "before", "should", "which", "their", "every", "would", "there", "these", "those", "other", "where", "while", "about", "after", "without", "within", "through", "instead", "itself", "always", "never"]);

// Mechanical flags on a declaration; advisory — the checklist questions still need answers.
function clarifyFlags(feature) {
  const behavior = String(feature.behavior ?? feature.user_visible_behavior ?? "");
  const verification = String(feature.verification ?? "");
  const flags = [];
  for (const [label, text] of [["behavior", behavior], ["verification", verification]]) {
    for (const match of text.matchAll(VAGUE_WORDS)) {
      flags.push(`vague wording in ${label}: "${match[0]}"`);
    }
  }
  if (!NAMES_A_CHECK.test(verification)) {
    flags.push("verification names no test or command");
  }
  const checked = verification.toLowerCase();
  for (const sentence of behavior.split(/(?<=[.!?])\s+/).map((entry) => entry.trim()).filter(Boolean)) {
    const words = (sentence.toLowerCase().match(/[a-z][a-z0-9-]{5,}/g) ?? []).filter((word) => !COMMON_WORDS.has(word));
    if (words.length > 0 && !words.some((word) => checked.includes(word.slice(0, Math.max(5, word.length - 2))))) {
      flags.push(`behavior sentence with no counterpart in the verification: "${sentence.length > 120 ? `${sentence.slice(0, 117)}...` : sentence}"`);
    }
  }
  return flags;
}

// "" when the value is a valid clarifications record, else what is wrong with it.
function clarificationsProblem(value) {
  if (value === "none" || value === "skipped") return "";
  if (!Array.isArray(value) || value.length === 0) {
    return 'must be "none", "skipped" or a non-empty list of {question, answer, source}';
  }
  for (const [index, entry] of value.entries()) {
    for (const key of ["question", "answer", "source"]) {
      if (!entry || typeof entry[key] !== "string" || !entry[key].trim()) {
        return `entry ${index + 1} is missing ${key}`;
      }
    }
  }
  return "";
}

function clarifyFeature(featureId, clarifyArgs) {
  const usage = "usage: node scripts/framework-check.mjs clarify <feature-id> [--record <answers.json>]";
  if (!featureId || featureId.startsWith("--")) {
    fail(usage);
  }
  const { features } = loadFeaturesWithState();
  const feature = features.find((item) => item.id === featureId);
  if (!feature) {
    fail(`feature ${featureId} not found in feature_list.json`);
  }
  if (clarifyArgs.length > 0) {
    if (clarifyArgs[0] !== "--record" || !clarifyArgs[1] || clarifyArgs.length > 2) {
      fail(usage);
    }
    recordClarifications(feature, clarifyArgs[1]);
    return;
  }
  const flags = clarifyFlags(feature);
  const recorded = feature.clarifications;
  const lines = [
    `=== Clarify ${feature.id} — ${feature.name ?? feature.title ?? ""} (${feature.state}) ===`,
    "Behavior:",
    `  ${feature.behavior ?? feature.user_visible_behavior ?? ""}`,
    "Verification:",
    `  ${feature.verification ?? ""}`,
    `Dependencies: ${(feature.dependencies ?? []).join(", ") || "none"}`,
    `README.md: ${feature.readme ? `needs no change — ${feature.readme}` : "must change after the feature passes (no \"readme\" reason declared)"}`,
    "Questions — answer each from the repository (cite the file) or ask the human:",
    ...CLARIFY_QUESTIONS.map((question, index) => `  ${index + 1}. ${question}`),
    flags.length ? "Flags:" : "Flags: none",
    ...flags.map((flag) => `  - ${flag}`),
    `Recorded: ${recorded === undefined ? "nothing yet" : Array.isArray(recorded) ? `${recorded.length} clarification(s)` : recorded}`,
    `Record the answers: npm run clarify -- ${feature.id} --record <answers.json>  (a JSON list of {"question", "answer", "source"}, source a repository path or "human"; [] records none)`,
    "If an answer changes what done means, stop: ask for the behavior in feature_list.json to be edited first, then clarify again.",
  ];
  console.log(lines.join(EOL));
}

function recordClarifications(feature, answersFile) {
  if (feature.state !== "planned" && feature.state !== "active") {
    fail(`feature ${feature.id} is ${feature.state} — only a planned or active feature takes clarifications`);
  }
  if (!existsSync(answersFile)) {
    fail(`answers file ${answersFile} not found`);
  }
  let answers;
  try {
    answers = JSON.parse(readFileSync(answersFile, "utf8"));
  } catch {
    fail(`answers file ${answersFile} is not valid JSON`);
  }
  const clarifications = Array.isArray(answers) && answers.length === 0 ? "none" : answers;
  if (clarifications === "skipped") {
    fail('"skipped" is recorded only by activate --skip-clarify');
  }
  const problem = clarificationsProblem(clarifications);
  if (problem) {
    fail(`answers file ${answersFile}: ${problem}`);
  }
  if (Array.isArray(clarifications)) {
    for (const [index, entry] of clarifications.entries()) {
      const source = entry.source.trim();
      if (source !== "human" && !existsSync(source.replace(/#.*$/, "").replace(/:\d+(?::\d+)?$/, ""))) {
        fail(`answers file ${answersFile}: entry ${index + 1} source ${source} is neither "human" nor a path in this repository`);
      }
    }
  }
  writeFeatureState(feature.id, { state: feature.state, evidence: feature.evidence, clarifications });
  pass(`Recorded ${Array.isArray(clarifications) ? `${clarifications.length} clarification(s)` : "clarifications: none"} for ${feature.id}`);
}

function activateFeature(featureId, activateArgs = []) {
  if (!featureId || featureId.startsWith("--")) {
    fail("usage: node scripts/framework-check.mjs activate <feature-id> [--skip-clarify]");
  }
  const unknown = activateArgs.filter((arg) => arg !== "--skip-clarify");
  if (unknown.length > 0) {
    fail(`activate: unknown option ${unknown[0]} (only --skip-clarify is accepted)`);
  }
  const skipClarify = activateArgs.includes("--skip-clarify");
  const { features } = loadFeaturesWithState();
  const feature = features.find((item) => item.id === featureId);
  if (!feature) {
    fail(`feature ${featureId} not found in feature_list.json`);
  }
  const otherActive = features.find((item) => item.state === "active" && item.id !== featureId);
  if (otherActive) {
    fail(`cannot activate ${featureId}: feature ${otherActive.id} is already active`);
  }
  if (feature.state === "active") {
    pass(`Feature ${featureId} is already active`);
    return;
  }
  if (feature.state === "passing" || feature.state === "blocked") {
    fail(`feature ${featureId} is ${feature.state} — it cannot be activated`);
  }
  if (feature.state !== "planned") {
    fail(`feature ${featureId} has unsupported state ${feature.state}`);
  }
  const unmet = getFeatureDependencies(feature).filter((dependencyId) => {
    const dependency = features.find((item) => item.id === dependencyId);
    return !dependency || dependency.state !== "passing";
  });
  if (unmet.length > 0) {
    fail(`feature ${featureId} has unmet dependencies: ${unmet.join(", ")} — complete those first`);
  }
  const laneFeatureId = laneFeatureIdFromBranch(getCurrentBranch());
  if (laneFeatureId && laneFeatureId !== featureId) {
    fail(`lane branch lane/${laneFeatureId} may only activate feature ${laneFeatureId}`);
  }
  if (feature.clarifications === undefined && !skipClarify) {
    fail(
      `feature ${featureId} has no clarifications recorded — run npm run clarify -- ${featureId}, answer its questions and record them with npm run clarify -- ${featureId} --record <answers.json> (or activate with --skip-clarify)`,
    );
  }
  const skipped = feature.clarifications === undefined;
  writeFeatureState(featureId, { state: "active", evidence: "", ...(skipped ? { clarifications: "skipped" } : {}) });
  pass(`Activated ${featureId}${skipped ? " without clarification (recorded clarifications: skipped)" : ""}`);
  refreshProgressDashboard();
}

// ---- Shape an idea into a declaration (feat-068) --------------------------------------
// The step before add-feature and clarify: an idea is matched against the declared features,
// the decision log and the tracked files, so the agent interviews the human from the code,
// and the fixed questions say what a declaration must settle. Read-only: it writes no file.

const SHAPE_QUESTIONS = [
  "What problem does it solve, and for whom?",
  "What does done look like from outside: what can a user do or see afterwards?",
  "What is out of scope?",
  "What must not change?",
  "How will it be verified: which tests or commands?",
  "What does it depend on: declared features or other work?",
  "Will a user see the change? If not, what is the reason README.md stays as it is (--readme)? A new npm script or Make target is documented either way.",
];
const SHAPE_ITEM_LIMIT = 10;
const SHAPE_FILE_LIMIT = 20;
const SHORT_COMMON_WORDS = new Set(["that", "with", "from", "this", "when", "what", "into", "have", "they", "them", "then", "than", "each", "make", "only", "more", "some", "also", "will", "does", "want", "need", "your", "like", "just", "been", "were", "could"]);

// The idea's main words: four letters or more, lowercased, common words dropped, each once.
function ideaWords(idea) {
  const words = idea.toLowerCase().match(/[a-z][a-z0-9-]{3,}/g) ?? [];
  return [...new Set(words.filter((word) => !COMMON_WORDS.has(word) && !SHORT_COMMON_WORDS.has(word)))];
}

// The idea words a text contains: a word in the text starts with the idea word's stem
// (clarifyFlags' prefix rule, five letters kept at least), so invoices matches invoice but
// turn does not match return, nor status state. A word starts after any character that is
// not a letter or digit (invoice_export) and at a camelCase hump (exportInvoice).
function matchedWords(words, text) {
  const lower = text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
  return words.filter((word) => new RegExp(`(?<![a-z0-9])${word.slice(0, Math.max(5, word.length - 2))}`).test(lower));
}

// Items with the words each matches, the rarest matches first (feat-073): an item scores the
// sum of log(N/df) over its words, N the list's item count and df how many items contain the
// word, so a word every item contains adds nothing and an item with only such words is
// dropped. Stable, so ties keep the list's order. The sum is the log of N^k over the product
// of the k words' df, so items are compared as those fractions, exactly, in BigInt: summed
// floating-point logs can split equal scores in the last digit, log(5) + log(5/4) against
// 2 × log(5/2), and break a tie.
function rankMatches(items, words, textOf) {
  const matches = items.map((item) => ({ item, words: matchedWords(words, textOf(item)) }));
  const count = BigInt(matches.length);
  const itemsWith = new Map(words.map((word) => [word, BigInt(matches.filter((match) => match.words.includes(word)).length)]));
  return matches
    .map((match) => ({ ...match, top: count ** BigInt(match.words.length), bottom: match.words.reduce((product, word) => product * itemsWith.get(word), 1n) }))
    .filter((match) => match.top > match.bottom)
    .sort((left, right) => {
      const rightOverLeft = right.top * left.bottom - left.top * right.bottom;
      return rightOverLeft > 0n ? 1 : rightOverLeft < 0n ? -1 : 0;
    })
    .map(({ item, words: hits }) => ({ item, words: hits }));
}

// DECISIONS.md's "### D-NNN: title" entries, each with its body.
function decisionEntries() {
  if (!existsSync("DECISIONS.md")) return [];
  return readFileSync("DECISIONS.md", "utf8").split(/^(?=### D-\d+)/m)
    .filter((chunk) => chunk.startsWith("### D-"))
    .map((chunk) => ({ heading: chunk.split(/\r?\n/)[0].replace(/^###\s*/, "").trim(), text: chunk }));
}

function shapeIdea(ideaArgs) {
  const idea = ideaArgs.join(" ").trim();
  if (!idea) {
    fail('usage: node scripts/framework-check.mjs shape "<idea>"');
  }
  const words = ideaWords(idea);
  const { features } = loadFeatures();
  const featureMatches = rankMatches(features, words, (feature) => `${feature.id} ${feature.name ?? ""} ${feature.behavior ?? feature.user_visible_behavior ?? ""}`);
  const decisionMatches = rankMatches(decisionEntries(), words, (decision) => decision.text);
  const tracked = listTrackedFiles();
  const fileMatches = tracked === null ? [] : rankMatches(
    tracked.filter((file) => file !== "feature_list.json" && file !== "DECISIONS.md"),
    words,
    (file) => {
      let content = "";
      try {
        content = readFileSync(file, "utf8");
      } catch {
        // Deleted or unreadable: matched on its path alone.
      }
      return `${file} ${content.includes("\0") ? "" : content}`;
    },
  );
  const list = (matches, limit, label) => [
    ...(matches.length ? matches.slice(0, limit).map(({ item, words: hits }) => `  - ${label(item)} (${hits.join(", ")})`) : ["  none"]),
    ...(matches.length > limit ? [`  … and ${matches.length - limit} more`] : []),
  ];
  const lines = [
    `=== Shape: ${idea} ===`,
    `Main words: ${words.join(", ") || "none"}`,
    `Related features (at most ${SHAPE_ITEM_LIMIT}):`,
    ...list(featureMatches, SHAPE_ITEM_LIMIT, (feature) => `${feature.id} ${feature.name ?? ""}`.trim()),
    `Related decisions (DECISIONS.md, at most ${SHAPE_ITEM_LIMIT}):`,
    ...list(decisionMatches, SHAPE_ITEM_LIMIT, (decision) => decision.heading),
    `Related files (tracked, at most ${SHAPE_FILE_LIMIT}):`,
    ...(tracked === null ? ["  none — not a git repository, so no tracked files"] : list(fileMatches, SHAPE_FILE_LIMIT, (file) => file)),
    "Questions — answer from the repository (cite the file), ask the human the rest in one message with the option you would pick:",
    ...SHAPE_QUESTIONS.map((question, index) => `  ${index + 1}. ${question}`),
    "Then: write the behavior and verification; the human approves the declaration before it is added;",
    "  npm run add-feature -- <id> <name> --behavior <text> --verification <text> [--depends a,b] [--readme \"<reason>\"];",
    "  record any architectural choice in DECISIONS.md; continue with npm run clarify -- <id> (the shape skill).",
  ];
  console.log(lines.join(EOL));
}

function migrateFeatureState() {
  const data = loadFeatures();
  let migrated = 0;
  for (const feature of data.features) {
    const hasInline = "state" in feature || "status" in feature || "evidence" in feature;
    if (!hasInline) {
      continue;
    }
    if (!existsSync(featureStatePath(feature.id))) {
      const state = getFeatureState(feature) ?? "planned";
      const evidence = typeof feature.evidence === "string" ? feature.evidence : "";
      writeFeatureState(feature.id, { state, evidence });
      console.log(`  migrated ${feature.id}: state=${state}`);
    } else {
      console.log(`  skipped ${feature.id}: shard already exists at ${featureStatePath(feature.id)}`);
    }
    delete feature.state;
    delete feature.status;
    delete feature.evidence;
    migrated += 1;
  }
  if (migrated === 0) {
    console.log("Nothing to migrate — feature_list.json already declares no inline state.");
    return;
  }
  writeFileAtomic("feature_list.json", `${JSON.stringify(data, null, 2)}${EOL}`);
  pass(`Migrated ${migrated} feature(s) to ${featureStateDir}/`);
}

function ensureFeatureGraph() {
  const { features } = loadFeaturesWithState();
  const ids = new Set();
  for (const feature of features) {
    if (ids.has(feature.id)) {
      fail(`duplicate feature id ${feature.id}`);
    }
    ids.add(feature.id);
  }

  const active = features.filter((feature) => getFeatureState(feature) === "active");
  if (active.length > 1) {
    fail(`WIP=1 violated: found ${active.length} active features`);
  }

  for (const feature of features) {
    for (const dependency of getFeatureDependencies(feature)) {
      if (!ids.has(dependency)) {
        fail(`feature ${feature.id} depends on missing feature ${dependency}`);
      }
    }
  }

  // A cycle (or a self-dependency) passed every other check, yet none of its features can
  // ever be activated: each waits on another that waits on it (#118).
  const byId = new Map(features.map((feature) => [feature.id, feature]));
  const done = new Set();
  const visit = (id, trail) => {
    if (done.has(id)) return;
    const loop = trail.indexOf(id);
    if (loop !== -1) fail(`dependency cycle: ${[...trail.slice(loop), id].join(" -> ")}`);
    for (const dependency of getFeatureDependencies(byId.get(id))) visit(dependency, [...trail, id]);
    done.add(id);
  };
  for (const feature of features) visit(feature.id, []);

  if (active.length === 1) {
    const notPassingDeps = getFeatureDependencies(active[0]).filter((dependency) => {
      const match = features.find((feature) => feature.id === dependency);
      return match && getFeatureState(match) !== "passing";
    });
    if (notPassingDeps.length > 0) {
      fail(
        `active feature ${active[0].id} has unmet dependencies: ${notPassingDeps.join(", ")}`,
      );
    }
  }
}

function ensureMakeTargets() {
  const contents = readText("Makefile");
  for (const target of requiredMakeTargets) {
    const pattern = new RegExp(`^${target}:`, "m");
    if (!pattern.test(contents)) {
      fail(`Makefile is missing target ${target}`);
    }
  }
}

function ensureCommandSurfaces() {
  // README links to the generated command reference, and AGENTS.md leads to it and to
  // `npm run help`, which describes each command, instead of repeating the list (feat-080). The
  // generated reference is checked against both command sources so it cannot drift.
  const readme = readText("README.md");
  if (!/\[[^\]]+\]\((?:\.\/)?docs\/HARNESS\.md(?:#[^)]*)?\)/.test(readme)) {
    fail("README.md must link to docs/HARNESS.md");
  }
  if (!existsSync("docs/HARNESS.md")) {
    fail("docs/HARNESS.md is missing — run npm run harness-docs");
  }
  const expectedDocs = renderHarnessDocs(readText("Makefile"), readJson("package.json"));
  if (normalizeEol(readText("docs/HARNESS.md")) !== normalizeEol(expectedDocs)) {
    fail("docs/HARNESS.md is out of date — run npm run harness-docs");
  }
  const agents = agentsText();
  for (const [route, named] of [["npm run help", /npm run help(?![\w-])/], ["docs/HARNESS.md", /docs\/HARNESS\.md/]]) {
    if (!named.test(agents)) fail(`AGENTS.md must lead to the commands: it does not name ${route}`);
  }
  pass("README links to the current command reference and AGENTS.md leads to it and to npm run help");
}

// Every MUST / MUST NOT rule in AGENTS.md says what enforces it (feat-048, D-055), in an
// <!-- enforced-by: ... --> comment on the rule's line or the comment lines right below it: a
// gate (arch rule ids must exist), or "none — <reason>". The none entries are the rules that
// are still prose only, the backlog for new gates.
function ensureMustRulesEnforced() {
  if (!existsSync("AGENTS.md")) return;
  const ruleIds = new Set((existsSync(".harness/arch-rules.json") ? readJson(".harness/arch-rules.json").rules ?? [] : []).map((rule) => rule.id));
  const lines = readText("AGENTS.md").split(/\r?\n/);
  const problems = [];
  let enforced = 0;
  let none = 0;
  lines.forEach((line, index) => {
    if (!/^\s*- \*\*MUST( NOT)?\*\*/.test(line)) return;
    const label = `AGENTS.md:${index + 1} "${line.trim().slice(0, 60)}…"`;
    const block = [line];
    for (let next = index + 1; next < lines.length && /^\s*<!--.*-->\s*$/.test(lines[next]); next += 1) block.push(lines[next]);
    const tag = block.map((entry) => entry.match(/<!--\s*enforced-by:\s*(.*?)\s*-->/)).find(Boolean);
    if (!tag || !tag[1]) {
      problems.push(`${label} has no <!-- enforced-by: <gate> --> or <!-- enforced-by: none — <reason> --> comment`);
      return;
    }
    const value = tag[1];
    if (/^none\b/i.test(value)) {
      if (!value.replace(/^none\b\s*[—:-]?\s*/i, "").trim()) problems.push(`${label} says enforced-by: none without a reason`);
      else none += 1;
      return;
    }
    const unknown = [...value.matchAll(/\barch-\d+\b/g)].map((match) => match[0]).filter((id) => !ruleIds.has(id));
    if (unknown.length > 0) problems.push(`${label} names ${unknown.join(", ")}, not in .harness/arch-rules.json`);
    else enforced += 1;
  });
  if (problems.length > 0) fail(problems.join("\n       "));
  if (enforced + none > 0) pass(`AGENTS.md MUST rules name what enforces them (${enforced} by a gate, ${none} prose only: enforced-by none)`);
}

// README contract (feat-052, D-061): README.md follows a conventional structure (based on the
// Standard Readme convention) and names nothing the repository does not have. What a check
// cannot judge (is each claim true, is each capability mentioned) is the readme-review skill's.
const README_SECTIONS = [
  ["an install section (Install, Installation, Getting Started, Quick Start or Setup)", /^(install|installation|getting started|quick ?start|setup)\b/i],
  ["a usage section (Usage, Examples, How to Use, How It Works or What It Does)", /^(usage|examples?|how to use|how it works|what (it|the [\w -]+) does)\b/i],
  ["a License section", /^licen[cs]e\b/i],
];
const README_PLACEHOLDER = /[<>*{}$]|\.\.\.|\bN{2,}\b|\bY{4}\b|\bX{2,}\b/;
// Fenced code is read as commands only under a shell info string or none (feat-053, D-062);
// ```text, ```json and the like hold sample output or source, not commands.
const README_SHELL_FENCE = /^(|bash|sh|shell|zsh|console|shell-session|powershell|ps1|pwsh|cmd|bat)$/i;

// A document's headings, prose lines and code (inline spans and shell fences), each with the index
// of its line; a fence's lines also carry the fence's index. README.md and AGENTS.md are read the
// same way.
function scanMarkdown(text) {
  // Blank out HTML comments, keeping line numbers.
  const lines = text.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, "")).split(/\r?\n/);
  let fenced = false;
  let shellFence = false;
  let opened;
  const headings = [];
  const prose = [];
  const code = [];
  lines.forEach((line, index) => {
    const fence = /^\s*(?:```|~~~)\s*(\S*)/.exec(line);
    if (fence) {
      fenced = !fenced;
      shellFence = fenced && README_SHELL_FENCE.test(fence[1]);
      opened = index;
      return;
    }
    if (fenced) {
      if (shellFence) code.push([index, line.replace(/(^|\s)#.*$/, ""), opened]); // a shell comment is not a command
      return;
    }
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) headings.push({ index, level: heading[1].length, text: heading[2] });
    else prose.push([index, line]);
    for (const span of line.matchAll(/`([^`]+)`/g)) code.push([index, span[1]]);
  });
  return { lines, headings, prose, code };
}

function readmeContractProblems(text, commands) {
  const markdown = scanMarkdown(text);
  const { lines, headings, prose } = markdown;
  const problems = [];
  const at = (index, message) => problems.push(`README.md:${index + 1}: ${message}`);

  // Structure.
  const titles = headings.filter((heading) => heading.level === 1);
  if (titles.length !== 1 || headings[0]?.level !== 1) {
    at(headings[0]?.index ?? 0, `start with exactly one level-1 title (found ${titles.length})`);
  }
  const firstSection = headings.find((heading) => heading.level === 2)?.index ?? lines.length;
  const described = prose.some(([index, line]) => index > (titles[0]?.index ?? -1) && index < firstSection && line.trim() && !/^\s*!?\[!\[|^\s*!\[/.test(line));
  if (!described) at(titles[0]?.index ?? 0, "add a short description of what the project does right after the title");
  const sections = headings.filter((heading) => heading.level === 2);
  for (const [name, pattern] of README_SECTIONS) {
    if (!sections.some((section) => pattern.test(section.text))) at(lines.length - 1, `add ${name}`);
  }
  if (lines.length > 100 && !sections.some((section) => /^(table of )?contents$/i.test(section.text))) {
    at(firstSection < lines.length ? firstSection : 0, `a README over 100 lines needs a "Table of Contents" section (${lines.length} lines)`);
  }

  for (const [index, message] of brokenReferences(markdown, commands)) at(index, message);
  return problems;
}

// The npm scripts and make targets this repository defines; null for a file it does not have.
function commandNames() {
  const scripts = existsSync("package.json") ? new Set(Object.keys(JSON.parse(readText("package.json").replace(/^\uFEFF/, "")).scripts ?? {})) : null;
  const targets = existsSync("Makefile") ? new Set(makeTargets(readText("Makefile"))) : null;
  return { scripts, targets };
}

// The targets a Makefile's rules define, several to a rule and continued lines included. NAME := value
// is a variable and a define block is text. A name with a dot or a slash is a file a rule builds
// (main.o, out/app) unless .PHONY lists it.
function makeTargets(makefile) {
  const rules = [...normalizeEol(makefile)
    .replace(/\\\n[ \t]*/g, " ")
    .replace(/^ *define\b[\s\S]*?^ *endef\b/gm, "")
    .matchAll(/^ *([^\s:=#$%"'`][^:=#$%"'`\n]*?) *::?(?![:=])(.*)$/gm)]
    .map(([, names, needs]) => ({ names: names.split(/\s+/), needs: needs.split("#")[0].split(/\s+/) }));
  const phony = new Set(rules.filter(({ names }) => names.includes(".PHONY")).flatMap(({ needs }) => needs));
  return rules.flatMap(({ names }) => names).filter((name) => /^\w[\w-]*$/.test(name) || (phony.has(name) && /^\w[\w./-]*$/.test(name)));
}

// A document's code as single commands that run at the repository root. `cd web`, when the
// repository has web/, aims the rest of its span or fence at that folder's own scripts and files.
function rootCommands(code, exists) {
  const commands = [];
  let fence;
  let elsewhere = false;
  for (const [index, snippet, opened] of code) {
    if (opened === undefined || opened !== fence) elsewhere = false;
    fence = opened;
    for (const command of snippet.split(/&&|\|\||[;|&]/)) {
      const cd = /^[\s($>]*cd\s+([^\s)]+)/.exec(command);
      if (cd) elsewhere ||= exists(cd[1]);
      else if (!elsewhere) commands.push([index, command]);
    }
  }
  return commands;
}

// Options that point npm, pnpm, yarn or make at another package.
const OTHER_PACKAGE = /\s(?:-w|--workspaces?|--prefix|--filter|-F|-C|--dir|--cwd)(?=[\s=]|$)/;

// Commands, links and paths a document names that the repository does not have, as [line index,
// message]. Paths are read from inline code, and from shell fences too with fencedPaths.
function brokenReferences({ prose, code }, { scripts = null, targets = null, exists = existsSync, fencedPaths = false } = {}) {
  const problems = [];
  const at = (index, message) => problems.push([index, message]);
  const commands = rootCommands(code, exists);
  for (const [index, snippet] of commands) {
    if (OTHER_PACKAGE.test(snippet.split(/\s--(?=\s|$)/)[0])) continue;
    if (scripts) {
      for (const match of snippet.matchAll(/\b(?:npm|pnpm|yarn) run(?: -s| --silent)? (\w[\w:.-]*)/g)) {
        if (!scripts.has(match[1])) at(index, `"${match[0]}" names a script package.json does not define`);
      }
      for (const match of snippet.matchAll(/\bnpm (test|start)\b/g)) {
        if (!scripts.has(match[1])) at(index, `"${match[0]}" needs a "${match[1]}" script in package.json`);
      }
    }
    if (targets) {
      for (const match of snippet.matchAll(/(?:^|[\s;&|(])make ([a-z][\w-]*)/g)) {
        if (!targets.has(match[1])) at(index, `"make ${match[1]}" names a target the Makefile does not define`);
      }
    }
  }
  const spans = prose.flatMap(([index, line]) => [...line.matchAll(/`([^`]+)`/g)].map((span) => [index, span[1]]));
  for (const [index, snippet] of fencedPaths ? commands : spans) {
    for (const word of snippet.split(/\s+/)) {
      const candidate = word.replace(/[,;:)]+$/, "");
      if (!/^(?:\.{1,2}\/)?[\w.-]+(?:\/[\w.-]*)+$/.test(candidate) || README_PLACEHOLDER.test(candidate) || candidate.includes("://")) continue;
      // Routes (/health/live) never match above. A term whose first segment is not in the
      // repository (application/json, openai/gpt-4o-mini) is still a path claim when it reads as
      // one: explicitly relative, a directory with a trailing slash, or a file with an extension.
      // A typo or a renamed root directory is then reported instead of skipped (#65).
      const pathLike = /^\.{1,2}\/|\/$|\.[A-Za-z][A-Za-z0-9]*$/.test(candidate);
      if (!pathLike && !exists(candidate.replace(/^\.\//, "").split("/")[0])) continue;
      if (!exists(candidate.replace(/\/$/, ""))) at(index, `\`${candidate}\` does not exist in the repository`);
    }
  }
  for (const [index, line] of prose) {
    for (const link of line.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const target = link[1];
      if (/^([a-z]+:|#)/i.test(target) || README_PLACEHOLDER.test(target)) continue;
      let file;
      try {
        file = decodeURI(target.replace(/[#?].*$/, ""));
      } catch {
        // A stray "%" made decodeURI throw and lint die with a stack trace (#120).
        at(index, `the link ${target} is not a valid URL (escape a literal % as %25)`);
        continue;
      }
      if (file && !exists(file)) at(index, `the link to ${file} points to a file that does not exist`);
    }
  }
  return problems;
}

function ensureReadmeContract() {
  if (!existsSync("README.md")) return;
  const problems = readmeContractProblems(readText("README.md"), commandNames());
  if (problems.length > 0) {
    fail(`README.md does not meet the README contract (see the readme-review skill):\n       ${problems.join("\n       ")}`);
  }
  pass("README.md follows the conventional structure and names only what exists");
}

// The quality config is optional, but a malformed one must fail lint, not surface only
// when someone finally enables the gates (feat-023).
function ensureQualityConfig() {
  if (!existsSync(QUALITY_CONFIG)) return;
  const errors = validateQualityConfig(readJson(QUALITY_CONFIG));
  if (errors.length > 0) {
    fail(`invalid ${QUALITY_CONFIG}: ${errors.join("; ")}`);
  }
}

function ensureShellScripts() {
  const shellScripts = [
    "init.sh",
    "scripts/check-arch.sh",
    "scripts/clean-state-check.sh",
    "scripts/session-trace.sh",
    "scripts/verify-feature.sh",
  ];
  for (const path of shellScripts) {
    ensureExists(path);
    const contents = readText(path);
    if (!contents.startsWith("#!/bin/bash")) {
      fail(`${path} must begin with #!/bin/bash`);
    }
  }
}

const MANIFEST_KEYS = ["harness", "version", "schemaVersions", "core", "instance", "templates", "productRoots", "optionalComponents", "customizationPoints"];

function matchesEntry(file, entry) {
  return entry.endsWith("/") ? file.startsWith(entry) : file === entry;
}

function templateEntries(templates) {
  return templates.map((entry) => {
    if (typeof entry === "string") {
      // legacy form: a bare path means a skeleton that stays under templates/
      return { from: entry, keep: true };
    }
    if (entry && typeof entry.from === "string") {
      return entry;
    }
    return null;
  });
}

function ensureManifest() {
  if (!existsSync(".harness/manifest.json")) {
    fail(".harness/manifest.json is missing");
  }
  const manifest = readJson(".harness/manifest.json");
  for (const key of MANIFEST_KEYS) {
    if (!(key in manifest)) {
      fail("manifest is missing required key " + key);
    }
  }
  for (const key of ["core", "instance", "templates", "productRoots"]) {
    if (!Array.isArray(manifest[key])) {
      fail("manifest " + key + " must be an array");
    }
  }
  // Only the framework's own repository sets this (feat-029, D-040); a typo such as "true"
  // would silently turn its self-tests off, so anything but a boolean fails.
  if ("frameworkRepository" in manifest && typeof manifest.frameworkRepository !== "boolean") {
    fail("manifest frameworkRepository must be true or false");
  }
  singleNoteMode(); // fails on anything but a boolean (feat-081)
  // A lane's 10-port block must fit below 65536 (feat-057).
  if ("lanePortBase" in manifest && !(Number.isInteger(manifest.lanePortBase) && manifest.lanePortBase >= 1024 && manifest.lanePortBase <= 65526)) {
    fail("manifest lanePortBase must be an integer from 1024 to 65526");
  }
  const templates = templateEntries(manifest.templates);
  if (templates.some((entry) => entry === null)) {
    fail("manifest template entries must be paths or { from, to | keep } objects");
  }
  // The shipped skill packs are what harness-upgrade refreshes inside skills/ (feat-026), so a
  // listed name without its SKILL.md would make the upgrade silently skip it.
  if ("shippedSkills" in manifest) {
    if (!Array.isArray(manifest.shippedSkills) || manifest.shippedSkills.some((name) => typeof name !== "string" || !name)) {
      fail("manifest shippedSkills must be an array of skill folder names");
    }
    for (const name of manifest.shippedSkills) {
      if (!existsSync(path.join("skills", name, "SKILL.md"))) {
        fail("manifest shipped skill is missing: skills/" + name + "/SKILL.md");
      }
    }
  }
  // Every declared surface must exist in the repository.
  for (const surface of manifest.core) {
    if (!existsSync(surface)) {
      fail("manifest core surface is missing: " + surface);
    }
  }
  for (const surface of manifest.instance) {
    if (!existsSync(surface)) {
      fail("manifest instance surface is missing: " + surface);
    }
  }
  for (const entry of templates) {
    if (!existsSync(entry.from)) {
      fail("manifest template skeleton is missing: " + entry.from);
    }
    if (entry.keep) continue;
    if (typeof entry.to !== "string" || !entry.to) {
      fail("manifest template " + entry.from + " must declare a destination to");
    }
    const optionalMarkers = (manifest.optionalComponents ?? []).flatMap((component) => component.markers ?? []);
    const optionalCovered = optionalMarkers.some((marker) => matchesEntry(entry.to, marker));
    const coreCollision = manifest.core.some((surface) => matchesEntry(entry.to, surface));
    if (coreCollision && !optionalCovered) {
      fail("manifest template destination collides with a CORE surface: " + entry.to);
    }
    const instanceCovered = manifest.instance.some((surface) => matchesEntry(entry.to, surface));
    if (!instanceCovered && !optionalCovered) {
      fail("manifest template destination is not declared as INSTANCE or an optional component: " + entry.to);
    }
  }
  // Classification coverage: every tracked file must be CORE, INSTANCE,
  // TEMPLATE, optional-component, or product-owned. Precedence when a file
  // matches several categories: instance > templates > core (a specific
  // claim overrides a directory-level CORE claim). Ambiguity between
  // INSTANCE and TEMPLATES is an error.
  let tracked = [];
  try {
    tracked = listTrackedFiles() ?? []; // null: not a git repository — coverage cannot be checked
  } catch (err) {
    fail(err.message);
  }
  if (tracked.length > 0) {
    const category = (file) => {
      const inInstance = manifest.instance.some((entry) => matchesEntry(file, entry));
      const inTemplates = templates.some((entry) => matchesEntry(file, entry.from));
      const inOptional = (manifest.optionalComponents ?? []).some((component) =>
        (component.markers ?? []).some((marker) => matchesEntry(file, marker)),
      );
      const inCore = manifest.core.some((entry) => matchesEntry(file, entry));
      const inProduct = manifest.productRoots.some((entry) => matchesEntry(file, entry));
      if (inInstance && inTemplates) return "ambiguous";
      if (inInstance) return "instance";
      if (inTemplates) return "template";
      if (inOptional) return "optional";
      if (inCore) return "core";
      if (inProduct) return "product";
      if (matchesEntry(file, "docs/")) return "product";
      return "unclassified";
    };
    for (const file of tracked) {
      const result = category(file);
      if (result === "unclassified") {
        fail("manifest does not classify tracked file: " + file);
      }
      if (result === "ambiguous") {
        fail("manifest classifies " + file + " as both instance and template");
      }
    }
  }
  pass("Harness manifest is valid and classifies every tracked file");
}
// `extra` adds fields to the record; with a `feature` it also names the file after it.
function recordTrail(kind, extra = {}) {
  const trailsDir = ".harness/trails";
  mkdirSync(trailsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  let commit = "unknown";
  try {
    commit = execSync("git rev-parse --short HEAD", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    commit = "not-a-git-repo";
  }
  const record = {
    kind,
    recorded_at: new Date().toISOString(),
    git_commit: commit,
    active_feature: getActiveFeatureId(),
    ...extra,
  };
  const path = trailsDir + "/" + stamp + "-" + kind + (extra.feature ? `-${extra.feature}` : "") + ".json";
  writeFileSync(path, JSON.stringify(record, null, 2) + EOL, "utf8");
  pass("Verification trail recorded: " + path);
}

function getActiveFeatureId() {
  if (!existsSync("feature_list.json")) {
    return "";
  }
  const { features } = loadFeaturesWithState();
  const active = features.find((feature) => getFeatureState(feature) === "active");
  return active ? active.id : "";
}

function isDirectorySafe(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

// The framework's own repository tests the harness on every check: the test layer runs the
// runner unit tests and e2e runs the adoption matrix. An adopting repository does neither on
// every check, because they test CORE files it may not edit and that only change on
// harness-upgrade; verify-chain (./init.sh) runs the smoke test once per session
// (feat-029, D-040). The marker is a manifest key only this repository sets: create-harness
// drops it from a new adopter's manifest, and harness-upgrade never carries it because it is
// not one of the framework-owned manifest keys.
function isFrameworkRepository() {
  if (!existsSync(".harness/manifest.json")) return false;
  try {
    return readJson(".harness/manifest.json").frameworkRepository === true;
  } catch {
    return false;
  }
}

// The harness's own unit tests (.harness/selftest/*.selftest.mjs, CORE). Files are enumerated and passed
// explicitly: glob patterns in --test args are expanded by Node on Windows but passed
// literally on Linux.
// The smoke test (*.smoke.mjs) checks what differs between machines in seconds; the full
// suite adds every *.selftest.mjs (feat-063, D-072). ./init.sh runs the smoke
// test; this repository's test layer and `selftest --full` run both.
function runSelfTests({ full = true } = {}) {
  const selfTestDir = path.join(".harness", "selftest");
  const wanted = (name) => name.endsWith(".smoke.mjs") || (full && name.endsWith(".selftest.mjs"));
  const testFiles = existsSync(selfTestDir)
    ? readdirSync(selfTestDir)
        .filter(wanted)
        .map((name) => path.join(selfTestDir, name))
    : [];
  if (testFiles.length === 0) {
    console.log(`[SKIP] No harness self-tests found (.harness/selftest/${full ? "*.selftest.mjs, *.smoke.mjs" : "*.smoke.mjs"})`);
    return;
  }
  console.log(full ? `Harness self-tests: full suite (${testFiles.length} files)` : `Harness self-tests: environment smoke test (${testFiles.length} file${testFiles.length === 1 ? "" : "s"}; selftest --full runs the whole suite)`);
  const result = spawnSync(process.execPath, ["--test", ...testFiles], { stdio: "inherit" });
  const exit = result.error ? 1 : (result.status ?? 1);
  if (exit !== 0) {
    fail("runner unit tests failed");
  }
  pass("Runner unit tests pass");
}

// The adoption matrix proves that create-harness and harness-upgrade turn the manifest and
// templates into working adopters, so it runs when the branch changes one of these; anything
// else it would retest unchanged, in about 13 minutes on Windows (feat-075, D-080).
const ADOPTION_FILES = [
  "scripts/create-harness.mjs",
  "scripts/harness-upgrade.mjs",
  "scripts/adoption-matrix.mjs",
  "scripts/stack-detect.mjs",
  ".harness/manifest.json",
];

function isAdoptionPath(file) {
  return ADOPTION_FILES.includes(file) || file.startsWith("templates/");
}

// Why the matrix must run, or null with the changed files when it may be skipped. CI, --full and
// HARNESS_CHECK_FULL=1 always run it; verify-feature's HARNESS_CHECK_FULL=gate does not.
function adoptionMatrixScope(e2eArgs) {
  if (e2eArgs.includes("--full")) return { reason: "--full" };
  if (process.env.HARNESS_CHECK_FULL === "1") return { reason: "HARNESS_CHECK_FULL=1" };
  const ci = process.env.CI ?? "";
  if (ci !== "" && ci !== "false" && ci !== "0") return { reason: `CI=${ci}` };
  const scope = changedFilesForScope();
  if (!scope) return { reason: "no default-branch base to compare with" };
  const touched = scope.files.filter(isAdoptionPath);
  if (touched.length > 0) return { reason: `${touched.length} adoption file(s) changed against ${scope.ref}, first ${touched[0]}` };
  return { reason: null, scope };
}

function reportE2eStatus(e2eArgs = []) {
  // npm runs the suite after this wrapper. An unconfigured-wrapper SKIP would
  // mask that suite's result in a dedicated end-to-end layer.
  if (!isFrameworkRepository() && process.env.npm_lifecycle_event === "e2e") {
    const product = productTest(".", "e2e");
    if (product.chained) {
      console.log(`Product e2e: ${product.cmd}`);
      return;
    }
  }
  // The adoption matrix is this repository's e2e layer (feat-004). It generates
  // throwaway adopter repos from the manifest and runs the harness in each.
  if (process.env.CW_SKIP_ADOPTION_MATRIX === "1") {
    console.log("[SKIP] Adoption matrix is reserved for framework repository CI");
    return;
  }
  if (process.env.CW_ADOPTION_CELL === "1") {
    console.log("[SKIP] e2e skipped inside an adoption cell (matrix recursion guard)");
    return;
  }
  // An adopter's e2e is its own product's end-to-end tests: until it wires them, the layer is
  // honestly unconfigured, not a PASS earned by the harness testing itself (feat-029, D-040).
  if (!isFrameworkRepository()) {
    console.log(
      "[SKIP] No end-to-end tests configured — point the e2e script at this project's own end-to-end tests (the framework's adoption matrix runs only in the framework repository)",
    );
    return;
  }
  const matrix = path.join("scripts", "adoption-matrix.mjs");
  if (!existsSync(matrix)) {
    console.log("[SKIP] Adoption matrix not present — e2e layer not configured");
    return;
  }
  // Checked only here, so an adopter e2e and the guards above behave as before (feat-075).
  const unknown = e2eArgs.filter((arg) => arg !== "--full");
  if (unknown.length > 0) fail(`unknown e2e option ${unknown[0]} (expected --full)`);
  if (process.env.CW_INIT_SH === "1") {
    console.log("[SKIP] Adoption matrix — not run at session start (./init.sh) — npm run e2e -- --full runs it");
    return;
  }
  const { reason, scope } = adoptionMatrixScope(e2eArgs);
  if (!reason) {
    console.log(
      `[SKIP] Adoption matrix — no adoption file changed against ${scope.ref} (${scope.files.length} changed file(s); it runs for ${ADOPTION_FILES.join(", ")} or templates/) — npm run e2e -- --full runs it`,
    );
    return;
  }
  console.log(`Adoption matrix runs: ${reason}`);
  const result = spawnSync(process.execPath, [matrix], { stdio: "inherit" });
  const exit = result.error ? 1 : (result.status ?? 1);
  if (exit !== 0) {
    process.exit(1);
  }
}

function reportDevStatus() {
  console.log("[SKIP] No dev server configured - wire a real dev flow before claiming this layer");
  process.exit(0);
}
function recordFeaturePass(featureId, evidence) {
  const { features } = loadFeatures();
  if (!features.some((item) => item.id === featureId)) {
    fail(`feature ${featureId} not found`);
  }
  // Writes only the shard — feature_list.json is never rewritten here, which
  // is the entire point: two lanes recording evidence for two different
  // features touch two different files and merge without conflict.
  writeFeatureState(featureId, { state: "passing", evidence });
  pass(`Recorded passing evidence for ${featureId}`);
  refreshProgressDashboard();
}

// ---- Ported harness operations (previously bash) -----------------------

const LAYER_BANNERS = {
  lint: "Layer 1: Static Analysis",
  typecheck: "Layer 1b: Type Checking",
  test: "Layer 2: Runtime Tests",
  build: "Layer 3: Build",
  e2e: "Layer 3b: E2E Tests",
  dev: "Dev Server",
};

const GRAPH_PASS = "Feature dependency graph and WIP contract are valid";

// Read the reporter, since npm aliases and Node flags can hide the test runner.
// Node's TAP and spec reporters give a pass count. pytest -q reports only the
// outcomes present, and exits zero even when every test was skipped.
function reportsNoPassingTests(line) {
  return /^(?:#|ℹ)\s+pass 0\s*$/.test(line.trim())
    || /^(?:=+ )?\d+ (?:skipped|xfailed|deselected)(?:, \d+ (?:skipped|xfailed|deselected|warnings?))* in [\d.]+s\b/.test(line.trim());
}

function testProject() {
  ensureFeatureGraph();
  ensureLaneWipContract();
  pass(GRAPH_PASS);
  if (isFrameworkRepository()) {
    if (process.env.CW_INIT_SH === "1") {
      console.log("[SKIP] Full harness self-tests — not run at session start, where ./init.sh runs the environment smoke test — npm run test runs them");
    } else {
      runSelfTests({ full: true });
    }
    return;
  }
  console.log("NOTE: harness self-tests are not part of this layer in an adopting project — ./init.sh runs them once per session; node scripts/framework-check.mjs selftest runs them on demand");
  const product = productTest();
  if (product.runtime) return runLayer("test", product);
  if (product.chained) console.log(`Product tests: ${product.cmd}`);
  else console.log(`[SKIP] Product tests — ${product.skip ?? "run npm run test for the project's own script"}`);
}

// Run one verification layer against the detected project stack.
// PASS when the resolved command exits with an allowed code, SKIP when the
// layer is not configured, FAIL otherwise (non-zero exit stops the chain).
function runLayer(layer, resolved) {
  const banner = LAYER_BANNERS[layer];
  if (!banner) {
    fail(`run-layer: unknown layer ${layer ?? "<none>"} (expected one of ${LAYERS.join(", ")})`);
  }

  console.log(`=== ${banner} ===`);
  const stack = resolved?.runtime ?? detectRuntime();
  const { cmd, skip } = resolved ?? resolveLayer(stack, layer);

  if (!cmd) {
    console.log(`  [SKIP] ${layer === "test" ? "Product tests — " : ""}${skip}`);
    return;
  }
  // The stock wrappers report their own result. A zero exit can mean SKIP.
  if (stack === "node" && cmd === "node scripts/framework-check.mjs test") return testProject();
  if (stack === "node" && cmd === "node scripts/framework-check.mjs e2e") return reportE2eStatus();
  // Guard against a layer script that delegates straight back to the runner
  // (e.g. a generator that injected `run-layer` as the script itself), or back to this
  // same layer, which would recurse. A script that runs real commands and also delegates to
  // another layer still runs: `vitest run && … run-layer e2e` skipped vitest entirely (#119).
  const steps = cmd.split(/&&|\|\||;/).map((step) => step.trim()).filter(Boolean);
  const delegation = /^node\s+\S*framework-check\.mjs\s+run-layer(?:\s+([\w-]+))?/;
  if (steps.every((step) => delegation.test(step)) || steps.some((step) => delegation.exec(step)?.[1] === layer)) {
    console.log("  [SKIP] layer script delegates back to the harness runner without a direct layer command");
    return;
  }

  // Node scripts rely on node_modules/.bin (eslint, tsc, …); npm adds it to
  // PATH when running scripts, so mirror that here for direct execution.
  const env = stack === "node"
    ? {
        ...process.env,
        PATH: `${path.join(process.cwd(), "node_modules", ".bin")}${path.delimiter}${process.env.PATH ?? ""}`,
      }
    : process.env;

  try {
    if (layer === "test") console.log(`Product tests: ${cmd}`);
    const pytest = stack === "python" && layer === "test";
    const output = execSync(cmd, {
      stdio: pytest ? ["inherit", "pipe", "inherit"] : "inherit",
      shell: true, env, encoding: "utf8", maxBuffer: 256 * 1024 * 1024,
    });
    if (pytest) {
      process.stdout.write(output);
      if (output.split(/\r?\n/).some(reportsNoPassingTests)) {
        console.log(`  [SKIP] ${banner}: pytest ran no passing tests (${cmd})`);
        return;
      }
    }
    console.log(`  [PASS] ${banner} complete (${cmd})`);
  } catch (err) {
    if (err.stdout) process.stdout.write(err.stdout);
    // pytest exits 5 when no tests were collected — not a failure, but nothing was verified
    // either, so it reports SKIP, never PASS (#97).
    if (stack === "python" && layer === "test" && err.status === 5) {
      console.log(`  [SKIP] ${banner}: pytest collected no tests (${cmd})`);
    } else {
      console.log(`  [FAIL] ${banner} failed (exit ${err.status ?? 1})`);
      process.exit(1);
    }
  }
}

// arch-005 (and any rule built on the "manifest" mode's classification
// coverage) only sees git-tracked files via `git ls-files` — a new file
// silently passes coverage until it's `git add`ed, then fails once it is,
// often first noticed in CI rather than locally (dogfooding feedback,
// Tier 1 item 1). Warn, don't fail: this is a heads-up about what the rule
// results below can and can't see yet, not a violation of anything.
function warnUntrackedFiles() {
  let untracked = [];
  try {
    // -z: paths unquoted, so a non-ASCII name is shown as itself, as coverage now sees it (#102).
    untracked = execSync("git ls-files --others --exclude-standard -z", {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: GIT_MAX_BUFFER,
    })
      .split("\0")
      .filter(Boolean);
  } catch {
    return; // not a git repository — nothing to warn about
  }
  if (untracked.length === 0) {
    return;
  }
  console.log(
    `[WARN] ${untracked.length} untracked file(s) exist — coverage rules below (e.g. arch-005) only see files git already tracks. Run \`git add\` then re-run check-arch to see what CI will actually evaluate:`,
  );
  for (const file of untracked.slice(0, 10)) {
    console.log(`         ${file}`);
  }
  if (untracked.length > 10) {
    console.log(`         ...and ${untracked.length - 10} more`);
  }
  console.log("");
}

function checkArch() {
  const rulesPath = ".harness/arch-rules.json";
  if (!existsSync(rulesPath)) {
    console.log("=== Architecture check skipped: no arch-rules.json found ===");
    return;
  }

  console.log("=== Architecture Constraint Check ===");
  console.log("");
  warnUntrackedFiles();
  const rules = readJson(rulesPath).rules ?? [];
  if (!Array.isArray(rules) || rules.length === 0) {
    console.log("[PASS] No architecture rules defined (acceptable for bootstrap)");
    return;
  }

  console.log(`Evaluating ${rules.length} rules...`);
  console.log("");
  let passing = true;

  for (const rule of rules) {
    console.log(`Rule: ${rule.id} — ${rule.description}`);
    if (rule.kind === "forbid") {
      const { error, skip, hits } = findForbiddenPattern(rule);
      if (skip) {
        console.log(`  [SKIP] ${skip}`);
      } else if (error) {
        console.log(`  [FAIL] rule ${rule.id}: ${error}`);
        console.log("");
        passing = false;
      } else if (hits.length > 0) {
        console.log(`  [FAIL] ${hits.length} forbidden match(es):`);
        for (const hit of hits) console.log(`    ${hit.file}:${hit.line}: ${hit.text}`);
        console.log(`  What: ${rule.what}`);
        console.log(`  Why: ${rule.why}`);
        console.log(`  Fix: ${rule.fix}`);
        console.log("");
        passing = false;
      } else {
        console.log("  [PASS]");
      }
      continue;
    }
    // A command rule passes only when its check exits 0 AND its output matches expect (#93):
    // output alone let a failing check pass when its FAIL message contained "PASS", and a
    // missing expect compiled to a regex that matches everything.
    if (typeof rule.check !== "string" || !rule.check.trim() || typeof rule.expect !== "string" || !rule.expect) {
      console.log(`  [FAIL] rule ${rule.id}: a command rule needs a non-empty check and expect`);
      console.log("");
      passing = false;
      continue;
    }
    let output = "";
    let exitCode = 0;
    try {
      output = execSync(rule.check, { encoding: "utf8", shell: true });
    } catch (err) {
      output = `${err.stdout ?? ""}${err.stderr ?? ""}`;
      exitCode = err.status ?? 1;
    }

    let matched = false;
    try {
      matched = new RegExp(rule.expect).test(output);
    } catch {
      fail(`rule ${rule.id} has an invalid expect pattern: ${rule.expect}`);
    }

    if (exitCode !== 0) {
      console.log(`  [FAIL] ${rule.what} (check exited ${exitCode})`);
      console.log(`  Why: ${rule.why}`);
      console.log(`  Fix: ${rule.fix}`);
      console.log("");
      passing = false;
    } else if (matched) {
      for (const line of output.split(/\r?\n/).filter((text) => text.includes("[WARN]"))) console.log(`  ${line.trim()}`);
      console.log("  [PASS]");
    } else {
      console.log(`  [FAIL] ${rule.what}`);
      console.log(`  Why: ${rule.why}`);
      console.log(`  Fix: ${rule.fix}`);
      console.log("");
      passing = false;
    }
  }

  console.log("");
  if (passing) {
    console.log("=== All architecture rules pass ===");
  } else {
    console.log("=== Architecture constraint violations found ===");
    process.exit(1);
  }
}

// A "forbid" rule (feat-041) bans a pattern in code instead of running a command: it searches
// the tracked files its `paths` globs match, minus its `allow` globs, line by line, with no
// dependency and no shell, so it behaves the same on Windows, Linux and macOS.
function findForbiddenPattern(rule) {
  if (typeof rule.pattern !== "string" || !rule.pattern) return { error: "a forbid rule needs a pattern" };
  let pattern;
  try {
    pattern = new RegExp(rule.pattern);
  } catch {
    return { error: `invalid pattern ${JSON.stringify(rule.pattern)}` };
  }
  const globList = (value) => Array.isArray(value) && value.every((item) => typeof item === "string" && item);
  if (!globList(rule.paths) || rule.paths.length === 0) return { error: "a forbid rule needs a non-empty paths list of globs" };
  if (rule.allow !== undefined && !globList(rule.allow)) return { error: "allow must be a list of globs" };
  let tracked;
  try {
    tracked = listTrackedFiles();
  } catch (err) {
    return { error: err.message };
  }
  // Like arch-005's classification coverage, the search needs git's index; a project that is
  // not a repository yet (a fresh adopter) reports SKIP instead of failing.
  if (tracked === null) return { skip: "not a git repository — forbid rules search tracked files" };
  const included = rule.paths.map(globToRegExp);
  const allowed = (rule.allow ?? []).map(globToRegExp);
  const hits = [];
  for (const file of tracked.sort()) {
    if (!included.some((glob) => glob.test(file)) || allowed.some((glob) => glob.test(file))) continue;
    let text;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue; // tracked but deleted from the working tree
    }
    if (text.includes("\0")) continue; // binary
    text.split(/\r?\n/).forEach((line, index) => {
      if (pattern.test(line)) hits.push({ file, line: index + 1, text: line.trim().slice(0, 160) });
    });
  }
  return { hits };
}

// Glob to RegExp for repository-relative paths with "/" separators: ** spans directories, *
// and ? stay within one, {a,b} picks one alternative.
function globToRegExp(glob) {
  let source = "";
  let braces = 0;
  for (let i = 0; i < glob.length; i += 1) {
    const char = glob[i];
    if (char === "*" && glob[i + 1] === "*") {
      const slash = glob[i + 2] === "/";
      source += slash ? "(?:.*/)?" : ".*";
      i += slash ? 2 : 1;
    } else if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else if (char === "{") { source += "(?:"; braces += 1; }
    else if (char === "}" && braces > 0) { source += ")"; braces -= 1; }
    else if (char === "," && braces > 0) source += "|";
    else source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${source}$`);
}

// ---- README stays current (feat-051, D-060) --------------------------------
// verifiedIds: gate-verified features (bound evidence). The newest one without a "readme"
// opt-out is the change README.md must postdate: changed in its verified commit, a later commit,
// or the working tree. A commit git cannot resolve (shallow clone, rewritten history) warns.
function readmeFreshness(verifiedIds) {
  const { features } = existsSync("feature_list.json") ? loadFeaturesWithState() : { features: [] };
  const latest = features
    .filter((feature) => verifiedIds.includes(feature.id) && !feature.readme)
    .map((feature) => ({ id: feature.id, evidence: parseEvidence(feature) }))
    .filter(({ evidence }) => typeof evidence?.commit === "string")
    .sort((a, b) => String(b.evidence.timestamp ?? "").localeCompare(String(a.evidence.timestamp ?? "")))[0];
  if (!latest) return { level: "pass", message: "No gate-verified feature asks for a README update yet" };
  if (!existsSync("README.md")) return { level: "fail", message: "README.md is missing — it describes the app being built" };
  const { id, evidence } = latest;
  const pending = gitCapture(["status", "--porcelain", "--", "README.md"]);
  if (pending) return { level: "pass", message: `README.md has changes since ${id} passed (uncommitted)` };
  const readmeCommit = gitCapture(["log", "-1", "--format=%H", "--", "README.md"]);
  if (!readmeCommit) return { level: "fail", message: `README.md has never been committed; describe the app, including what ${id} added, and commit it` };
  const ancestor = spawnSync("git", ["merge-base", "--is-ancestor", evidence.commit, readmeCommit]);
  if (ancestor.status === 0) return { level: "pass", message: `README.md changed at or after ${id} passed (${evidence.commit})` };
  if (ancestor.status === 1) {
    return {
      level: "fail",
      message: `README.md was last changed before ${id} passed (${evidence.commit}). Contrast it with the repository (the readme-review skill) and update it to describe what the app does now, or, if users see no change, ask a person to approve a "readme": "<reason>" on ${id} in feature_list.json`,
    };
  }
  return { level: "warn", message: `cannot tell whether README.md changed after ${id} passed: commit ${evidence.commit} is not in this clone's history` };
}

// ---- A new command is documented (feat-082, D-085) --------------------------
// Whatever a feature's "readme" reason says: a command nobody can find is not finished.
// docs/HARNESS.md lists every command by itself, so being there says nothing about its use.

const DOCUMENT_FILE = /\.(?:mdx?|markdown|txt|rst|adoc|html?)$/i;

// Whether a document names a command: `npm run x` anywhere, `make x` or `yarn x` as code. A name
// alone in backticks does not count: `release` or `coverage` may be a skill, a file or a key.
function namesCommand({ lines, code }, name) {
  const word = `${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w:-]|\\.\\w)`;
  const flags = "(?:\\s+-\\S+)*";
  const run = new RegExp(`\\b(?:npm|pnpm|yarn|bun)${flags}\\s+run(?:-script)?${flags}\\s+${word}`);
  const short = new RegExp(`(?:^|[^\\w-])(?:(?:npm|pnpm|yarn|bun)${flags}|make(?:\\s+[^\\s&|;]+)*?)\\s+${word}`);
  return run.test(lines.join("\n")) || code.some(([, snippet]) => short.test(snippet));
}

function checkNewCommands(sessions, check) {
  console.log("");
  console.log("--- New Commands ---");
  const previous = sessions.at(-2);
  const { commit, unknown } = factsBoundary(previous);
  if (!commit) {
    console.log(`  [WARN] New commands not checked: ${unknown ?? "this is the first session note"}`);
    return;
  }
  // A file the commit does not have defined no command then.
  const then = (file) => gitCapture(["show", `${commit}:./${file}`]) ?? "";
  let scriptsThen;
  try {
    scriptsThen = Object.keys(JSON.parse(then("package.json").replace(/^\uFEFF/, "") || "{}").scripts ?? {});
  } catch {
    console.log(`  [WARN] New commands not checked: package.json was not valid JSON in ${notePath(previous)}'s commit`);
    return;
  }
  const { scripts, targets } = commandNames();
  const added = (now, before) => [...(now ?? [])].filter((name) => !before.includes(name));
  const commands = [
    ...added(scripts, scriptsThen).map((name) => ({ name, command: `npm run ${name}` })),
    ...added(targets, makeTargets(then("Makefile"))).map((name) => ({ name, command: `make ${name}` })),
  ];
  if (commands.length === 0) {
    check(true, `No npm script or Make target is new since ${notePath(previous)}`);
    return;
  }
  const documents = [...new Set(["README.md", ...gitLines("ls-files", "--cached", "--others", "--exclude-standard", "--", "docs")])]
    .filter((file) => DOCUMENT_FILE.test(file) && file !== "docs/HARNESS.md" && existsSync(file))
    .map((file) => scanMarkdown(withoutQualityBlock(readText(file))));
  const missing = commands.filter(({ name }) => !documents.some((document) => namesCommand(document, name)));
  check(
    missing.length === 0,
    `README.md or docs/ names each new command: ${[...new Set(commands.map(({ name }) => name))].sort().join(", ")}`,
    `Neither README.md nor a document under docs/ names what was added since ${notePath(previous)}: ${missing.map(({ command }) => `\`${command}\``).join(", ")}. Say there what it does and when to use it. For a feature that already passed, use README.md: evidence-check refuses other documents that change after the gate. docs/HARNESS.md does not count, and a feature's "readme" reason does not cover a new command.`,
  );
}

// ---- Opt-in pre-commit hook (feat-043, D-054) ------------------------------
// A git hook works for every agent and human alike. It lives under scripts/ (CORE), so
// create-harness copies it and harness-upgrade refreshes it. It runs only the fast static
// checks; the full check before committing stays a step of the workflow.

const HOOKS_DIR = "scripts/hooks";
const PRE_COMMIT_STEPS = ["lint", "check-arch"];

function preCommit() {
  for (const step of PRE_COMMIT_STEPS) {
    console.log(`[pre-commit] npm run ${step}`);
    const run = spawnSync(`npm run ${step}`, { stdio: "inherit", shell: true });
    if (run.error || (run.status ?? 1) !== 0) {
      console.log("");
      console.log(`[pre-commit] Commit blocked: npm run ${step} failed. Fix what it reports, rerun "npm run ${step}", then commit again.`);
      process.exit(1);
    }
  }
  console.log("[pre-commit] lint and architecture rules pass (the full npm run check is still yours to run)");
}

// ---- Autonomy policy and npm run pr (feat-065, D-074) ---------------------------------
// .harness/autonomy.json says how far an agent goes without asking. Merging is never done here:
// with merge auto, npm run pr enables GitHub's auto-merge, which waits for the base branch's
// required checks and merges only when they pass.

const AUTONOMY_PATH = ".harness/autonomy.json";
const AUTONOMY_STOPS = ["spend", "redeclare", "gate-fails-twice", "ci-fails-twice", "destructive"];
const AUTONOMY_REQUIRED_STOPS = ["spend", "destructive"];
// freshSessionPerFeature (feat-067): each feature starts in a new conversation; absent means true.
const AUTONOMY_DEFAULT = { merge: "ask", continue: "ask", stopFor: AUTONOMY_STOPS, freshSessionPerFeature: true };

// The validated policy; the safe default when the file is absent.
function loadAutonomy() {
  if (!existsSync(AUTONOMY_PATH)) return { ...AUTONOMY_DEFAULT, source: "default" };
  let policy;
  try {
    policy = readJson(AUTONOMY_PATH);
  } catch (error) {
    fail(`${AUTONOMY_PATH} is not valid JSON: ${error.message}`);
  }
  // Valid JSON that is not an object (null, an array) crashed on policy.merge below (#120).
  if (!policy || typeof policy !== "object" || Array.isArray(policy)) fail(`${AUTONOMY_PATH} must be a JSON object`);
  const unknown = Object.keys(policy).filter((key) => !["$comment", "merge", "continue", "stopFor", "freshSessionPerFeature"].includes(key));
  if (unknown.length > 0) fail(`${AUTONOMY_PATH} has unknown key(s): ${unknown.join(", ")}`);
  if (!["ask", "auto"].includes(policy.merge)) fail(`${AUTONOMY_PATH} merge must be "ask" or "auto"`);
  if (!["ask", "next-feature"].includes(policy.continue)) fail(`${AUTONOMY_PATH} continue must be "ask" or "next-feature"`);
  if (policy.freshSessionPerFeature !== undefined && typeof policy.freshSessionPerFeature !== "boolean") fail(`${AUTONOMY_PATH} freshSessionPerFeature must be true or false`);
  if (!Array.isArray(policy.stopFor)) fail(`${AUTONOMY_PATH} stopFor must be an array`);
  const unknownStops = policy.stopFor.filter((stop) => !AUTONOMY_STOPS.includes(stop));
  if (unknownStops.length > 0) fail(`${AUTONOMY_PATH} stopFor has unknown case(s): ${unknownStops.join(", ")} (known: ${AUTONOMY_STOPS.join(", ")})`);
  const missing = AUTONOMY_REQUIRED_STOPS.filter((stop) => !policy.stopFor.includes(stop));
  if (missing.length > 0) fail(`${AUTONOMY_PATH} stopFor must keep ${missing.join(" and ")}: an agent always stops before spending money or destroying data`);
  return { merge: policy.merge, continue: policy.continue, stopFor: policy.stopFor, freshSessionPerFeature: policy.freshSessionPerFeature ?? true, source: AUTONOMY_PATH };
}

function ensureAutonomyPolicy() {
  if (!existsSync(AUTONOMY_PATH)) return;
  const policy = loadAutonomy();
  pass(`${AUTONOMY_PATH} is valid (merge ${policy.merge}, continue ${policy.continue}); freshSessionPerFeature ${policy.freshSessionPerFeature}`);
}

function autonomyLine() {
  const policy = loadAutonomy();
  return `Autonomy (${policy.source === "default" ? "default policy" : policy.source}): merge ${policy.merge}, continue ${policy.continue}; always stop for ${policy.stopFor.join(", ")}; freshSessionPerFeature ${policy.freshSessionPerFeature}`;
}

function defaultBranchName() {
  const head = gitCapture(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  if (head) return head.replace(/^origin\//, "");
  for (const name of ["master", "main"]) {
    if (gitCapture(["rev-parse", "--verify", "--quiet", `refs/heads/${name}`]) !== null) return name;
    if (gitCapture(["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${name}`]) !== null) return name;
  }
  return null;
}

// The pull request's title and body: the latest session note when this branch added or changed
// it, else the branch's own commits, else the last commit. The note alone titled an adopter's
// harness upgrade after an unrelated live run (feat-074, D-079).
function pullRequestText() {
  const found = findDefaultBase();
  const latest = existsSync("progress") ? progressSessions().at(-1) : undefined;
  // --relative: paths from the current directory, like the note's, when the harness lives in a
  // subfolder of its git repository.
  const branchFiles = found ? (gitCapture(["diff", "--name-only", "--relative", `${found.base}..HEAD`]) ?? "").split(/\r?\n/) : [];
  if (latest && branchFiles.includes(`progress/${latest.filename}`)) {
    const [heading, ...rest] = readText(path.join("progress", latest.filename)).split(/\r?\n/);
    const title = heading.split(" — ").slice(2).join(" — ").trim() || heading.replace(/^#+\s*/, "");
    return { title, body: rest.join("\n").trim() };
  }
  const subjects = found ? (gitCapture(["log", "--no-merges", "--reverse", "--format=%s", `${found.base}..HEAD`]) ?? "").split(/\r?\n/).filter(Boolean) : [];
  if (subjects.length > 0) return { title: subjects[0], body: subjects.map((subject) => `- ${subject}`).join("\n") };
  return { title: gitCapture(["log", "-1", "--format=%s"]) ?? "Changes", body: gitCapture(["log", "-1", "--format=%b"]) ?? "" };
}

// timeoutMs bounds a call that must not hold up its caller (the session brief, feat-067); a
// timed-out call reads as a failed one.
function runGh(args, { timeoutMs } = {}) {
  const bin = process.env.GH_BIN || "gh";
  const [command, prefix] = /\.(mjs|js)$/.test(bin) ? [process.execPath, [bin]] : [bin, []];
  const result = spawnSync(command, [...prefix, ...args], { encoding: "utf8", ...(timeoutMs ? { timeout: timeoutMs } : {}) });
  return { missing: result.error?.code === "ENOENT", exit: result.error ? 1 : (result.status ?? 1), stdout: (result.stdout ?? "").trim(), stderr: (result.stderr ?? "").trim() };
}

// The open pull request whose head is `branch`, through gh. Looked up by head branch: `gh pr view
// <branch>` reads a numeric branch name ("123") as a pull request number, and merge then enabled
// auto-merge on that unrelated pull request (#121). A failing call or odd output is no URL.
function openPullRequestFor(branch, options) {
  const existing = runGh(["pr", "list", "--head", branch, "--state", "open", "--json", "number,url"], options);
  if (existing.missing || existing.exit !== 0) return { missing: existing.missing, url: null };
  try {
    const open = JSON.parse(existing.stdout);
    return { missing: false, url: Array.isArray(open) && typeof open[0]?.url === "string" ? open[0].url : null };
  } catch {
    return { missing: false, url: null };
  }
}

function openPullRequest() {
  const policy = loadAutonomy();
  const branch = getCurrentBranch();
  const base = defaultBranchName();
  if (!branch) fail("pr: not on a branch");
  if (!base) fail("pr: cannot tell the default branch (no origin/HEAD, master or main)");
  if (branch === base) fail(`pr: ${branch} is the default branch; work on a feature branch and run npm run pr there`);
  const push = spawnSync("git", ["push", "-u", "origin", branch], { encoding: "utf8" });
  if (push.error || push.status !== 0) fail(`pr: git push failed, so no pull request was opened: ${(push.stderr ?? push.error?.message ?? "").trim()}`);
  pass(`Pushed ${branch} to origin`);

  const existing = openPullRequestFor(branch);
  if (existing.missing) {
    console.log(`NOTE: gh not found (set GH_BIN, or install the GitHub CLI): ${branch} is pushed; open its pull request against ${base} yourself`);
    printContinue(policy);
    return;
  }
  let url = existing.url;
  if (url) {
    pass(`Pull request already open: ${url}`);
  } else {
    const { title, body } = pullRequestText();
    const scratch = mkdtempSync(path.join(os.tmpdir(), "harness-pr-"));
    const bodyFile = path.join(scratch, "body.md");
    writeFileSync(bodyFile, `${body}${EOL}`, "utf8");
    const created = runGh(["pr", "create", "--base", base, "--head", branch, "--title", title, "--body-file", bodyFile]);
    rmSync(scratch, { recursive: true, force: true });
    if (created.exit !== 0) fail(`pr: gh pr create failed: ${created.stderr || created.stdout}`);
    url = created.stdout.split(/\r?\n/).filter(Boolean).at(-1);
    pass(`Opened ${url}`);
  }

  if (policy.merge !== "auto") {
    console.log(`Autonomy: merge is "ask" (${policy.source}) — the pull request waits for a person to merge it`);
  } else {
    const auto = runGh(["pr", "merge", url, "--auto", "--merge"]);
    if (auto.exit === 0) {
      pass("Auto-merge enabled: GitHub merges the pull request when its required checks pass");
    } else {
      console.log(`NOTE: GitHub refused auto-merge (${auto.stderr || auto.stdout}); the pull request stays open. Auto-merge needs required checks on ${base} (branch protection) and auto-merge allowed in the repository settings.`);
    }
  }
  printContinue(policy);
}

// What comes after the pull request: the continue policy, then the next session's prompt
// (feat-067). Printed on every path that pushed the branch, gh or not.
function printContinue(policy) {
  // continue is independent of merge: the merge "ask" path returned before saying it (#122).
  console.log(policy.continue === "next-feature"
    ? "Autonomy: continue is next-feature — start the next unblocked planned feature on a branch stacked on this one"
    : `Autonomy: continue is "ask" (${policy.source}) — stop here and report; a person decides what comes next`);
  if (!existsSync("feature_list.json")) return;
  const status = nextFeatureStatus();
  if (!status.next || status.active) {
    console.log(nextStatusMessage(status));
  } else if (policy.continue !== "next-feature") {
    console.log("For a person: the prompt that starts the next feature's session:");
    printNextPrompt(status.next);
  } else if (policy.freshSessionPerFeature) {
    console.log("Autonomy: freshSessionPerFeature — end this conversation and start the next feature in a new session (a new session or a new chat) with this prompt:");
    printNextPrompt(status.next);
  } else {
    console.log("Autonomy: freshSessionPerFeature is false — start the next feature in this conversation:");
    printNextPrompt(status.next);
  }
}

// ---- One session per feature (feat-067) ---------------------------------------------
// A long conversation degrades an agent's attention, so each feature starts from a fresh
// context: npm run next names the next unblocked planned feature and prints the prompt that
// starts its session; npm run pr ends with the same prompt.

// Startable: planned, and every dependency passing without stale evidence (the brief's
// "Can start next" uses the same test).
function featureStartable(feature, byId) {
  return (feature.dependencies ?? []).every((id) => byId.has(id) && (getFeatureState(byId.get(id)) ?? "planned") === "passing" && !hasStaleEvidence(byId.get(id)));
}

function nextFeatureStatus() {
  const { features } = loadFeaturesWithState();
  const byId = new Map(features.map((feature) => [feature.id, feature]));
  const stateOf = (feature) => getFeatureState(feature) ?? "planned";
  const planned = features.filter((feature) => stateOf(feature) === "planned");
  return {
    active: features.find((feature) => stateOf(feature) === "active"),
    next: planned.find((feature) => featureStartable(feature, byId)),
    // Each waiting feature with the dependencies it still needs; a passing one with stale
    // evidence says so, since it reads as passing everywhere else.
    waiting: planned.filter((feature) => !featureStartable(feature, byId)).map((feature) => ({
      feature,
      needs: (feature.dependencies ?? []).filter((id) => !featureStartable({ dependencies: [id] }, byId))
        .map((id) => (byId.has(id) && hasStaleEvidence(byId.get(id)) ? `${id} (passing, stale evidence: re-run verify-feature)` : id)),
    })),
  };
}

// What npm run next says when it has no prompt to print.
function nextStatusMessage({ active, waiting }) {
  if (active) return `${active.id} — ${active.name} is active: finish it before starting another feature (WIP=1)`;
  if (waiting.length) return `No planned feature can start: ${waiting.map(({ feature, needs }) => `${feature.id} (needs ${needs.join(", ")})`).join("; ")}`;
  return "No planned feature left: the plan is done";
}

function nextSessionPrompt(feature) {
  const branch = isGitRepo() ? getCurrentBranch() : "";
  return [
    `Work on ${feature.id} — ${feature.name} in this repository, and only on that feature.`,
    "Read AGENTS.md, run ./init.sh and read the session brief it prints.",
    ...(branch ? [`Create ${feature.id}'s branch from ${branch}.`] : []),
    `Then follow the feature cycle for ${feature.id}: clarify, activate, implement, review, verify-feature, npm run pr.`,
  ].join(" ");
}

function printNextPrompt(feature) {
  console.log("--- prompt for the next session ---");
  console.log(nextSessionPrompt(feature));
  console.log("--- end of prompt ---");
}

function printNext() {
  const status = nextFeatureStatus();
  if (!status.next || status.active) {
    console.log(nextStatusMessage(status));
    return;
  }
  console.log(`Next: ${status.next.id} — ${status.next.name}`);
  printNextPrompt(status.next);
}

// ---- Run the plan unattended (feat-072) ----------------------------------------------
// An agent that cannot start a session itself stops after npm run pr. npm run run-plan starts
// one headless Claude Code session per feature with npm run next's prompt, until a stop. Every
// session spends tokens: starting run-plan is a person's approval of --max sessions of spend,
// and AGENTS.md says an agent never starts it.

// What a session may do without asking; --permission-mode dontAsk denies everything else.
// Pushing and opening the pull request happen inside npm run pr, so no git push or gh rule;
// no git branch rule either, since it also deletes and moves branches.
const RUN_PLAN_ALLOWED_TOOLS = [
  "Read", "Edit", "Write", "Glob", "Grep", "Agent", "Skill",
  "Bash(npm run *)", "Bash(node scripts/framework-check.mjs *)", "Bash(./init.sh)",
  ...["status", "diff", "log", "show", "add", "commit", "checkout -b", "switch -c", "rev-parse"].map((verb) => `Bash(git ${verb} *)`),
];

// Set in every session's environment: the allow-list lets a session run npm scripts, so this
// is what stops one from starting a nested run-plan nobody approved.
const RUN_PLAN_SESSION_ENV = "HARNESS_RUN_PLAN";

function runPlanOptions(argv) {
  if (process.env[RUN_PLAN_SESSION_ENV]) fail("run-plan: refused inside a run-plan session: an agent never starts run-plan, only a person does");
  const options = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (argv[i] !== "--max" && argv[i] !== "--budget-usd") fail(`run-plan: unknown argument ${argv[i]}; usage: run-plan --max <n> [--budget-usd <x>]`);
    options[argv[i]] = argv[i + 1] ?? "";
  }
  const { "--max": max = "", "--budget-usd": budget } = options;
  if (!/^[1-9]\d*$/.test(max)) {
    fail("run-plan: --max <n> is required, a positive whole number: every session spends tokens, and n is how many sessions you approve (an agent never starts run-plan)");
  }
  if (budget !== undefined && !(/^(\d+\.?\d*|\.\d+)$/.test(budget) && Number(budget) > 0)) fail("run-plan: --budget-usd must be a positive number of dollars");
  return { max: Number(max), budget };
}

function runPlan(argv) {
  const { max, budget } = runPlanOptions(argv);
  const bin = process.env.CLAUDE_BIN || "claude";
  const [command, prefix] = /\.(mjs|cjs|js)$/.test(bin) ? [process.execPath, [bin]] : [bin, []];
  const sessions = [];
  const stop = (reason, code) => {
    console.log(`Stopped: ${reason}`);
    const ran = sessions.map((session) => `${session.id} (exit ${session.exit})`).join(", ");
    console.log(`Summary: ${sessions.length} session(s) run${ran ? `: ${ran}` : ""}`);
    process.exit(code);
  };
  // What the last session left is checked before --max, so the last one is judged too.
  for (;;) {
    const status = nextFeatureStatus();
    if (status.active) stop(nextStatusMessage(status), 1);
    if (!status.next) stop(nextStatusMessage(status), 0);
    const feature = status.next;
    if (feature.id === sessions.at(-1)?.id) stop(`${feature.id} is offered again: its session ended without finishing it (see ${sessions.at(-1).log})`, 1);
    if (sessions.length === max) stop(`${max} session(s) run, the --max you approved`, 0);
    mkdirSync(".harness/logs/run-plan", { recursive: true });
    if (!existsSync(".harness/logs/.gitignore")) writeFileSync(".harness/logs/.gitignore", `*${EOL}`, "utf8");
    const started = Date.now();
    const log = `.harness/logs/run-plan/${feature.id}-${new Date(started).toISOString().replace(/[-:]|\.\d+/g, "")}.log`;
    const fd = openSync(log, "w");
    // stream-json logs every tool call and permission denial, not only the final reply.
    const result = spawnSync(command, [
      ...prefix, "-p", nextSessionPrompt(feature), "--output-format", "stream-json", "--verbose",
      "--permission-mode", "dontAsk", "--allowedTools", RUN_PLAN_ALLOWED_TOOLS.join(","),
      ...(budget ? ["--max-budget-usd", budget] : []),
    ], { stdio: ["ignore", fd, fd], env: { ...process.env, [RUN_PLAN_SESSION_ENV]: "1" } });
    closeSync(fd);
    if (result.error) {
      rmSync(log, { force: true });
      stop(`cannot start ${bin} (${result.error.code ?? result.error.message}). Set CLAUDE_BIN to the Claude Code binary (on Windows, claude.exe: Node cannot start the npm claude.cmd shim)`, 1);
    }
    const exit = result.status ?? 1;
    sessions.push({ id: feature.id, exit, log });
    console.log(`${feature.id}: exit ${exit}, ${formatDuration(Date.now() - started)}, log ${log}`);
    if (exit !== 0) stop(`the session for ${feature.id} exited ${exit}: see ${log}`, 1);
  }
}

// ---- Opt-in push and commit-message hooks (feat-058, D-068) ------------------------
// Installed with pre-commit (they live in the same core.hooksPath folder). pre-push refuses a
// push to the default branch unless HARNESS_ALLOW_DEFAULT_PUSH=1; commit-msg applies the rules
// in .harness/commit-rules.json, which ship disabled.

const HOOK_FILES = ["pre-commit", "pre-push", "commit-msg"];
const COMMIT_RULES_PATH = ".harness/commit-rules.json";
const COMMIT_RULE_KEYS = new Set(["$comment", "enabled", "subjectPattern", "maxSubjectLength", "forbid"]);
const ZERO_SHA = /^0+$/;

function prePush(remote) {
  const remoteHead = gitCapture(["symbolic-ref", "--short", `refs/remotes/${remote}/HEAD`]);
  const defaults = remoteHead ? [remoteHead.slice(remote.length + 1)] : ["master", "main"];
  const lines = readFileSync(0, "utf8").split(/\r?\n/).filter(Boolean);
  const hits = [];
  for (const line of lines) {
    const [, , remoteRef] = line.split(" ");
    const branch = remoteRef?.startsWith("refs/heads/") ? remoteRef.slice("refs/heads/".length) : null;
    if (branch && defaults.includes(branch)) hits.push(branch);
  }
  if (hits.length === 0) return;
  if (process.env.HARNESS_ALLOW_DEFAULT_PUSH === "1") {
    console.log(`[pre-push] Pushing to ${hits.join(", ")} on ${remote}: allowed by HARNESS_ALLOW_DEFAULT_PUSH=1`);
    return;
  }
  console.error(`[pre-push] Push blocked: ${[...new Set(hits)].join(", ")} is the default branch of ${remote}.`);
  console.error("[pre-push] Push a feature branch and open a pull request instead. To push anyway, run the push with HARNESS_ALLOW_DEFAULT_PUSH=1.");
  process.exit(1);
}

// The rules file, validated; null when it is absent. Lint calls this too.
function loadCommitRules() {
  if (!existsSync(COMMIT_RULES_PATH)) return null;
  let rules;
  try {
    rules = readJson(COMMIT_RULES_PATH);
  } catch (error) {
    fail(`${COMMIT_RULES_PATH} is not valid JSON: ${error.message}`);
  }
  if (!rules || typeof rules !== "object" || Array.isArray(rules)) fail(`${COMMIT_RULES_PATH} must be a JSON object`);
  const unknown = Object.keys(rules).filter((key) => !COMMIT_RULE_KEYS.has(key));
  if (unknown.length > 0) fail(`${COMMIT_RULES_PATH} has unknown key(s): ${unknown.join(", ")}`);
  if (typeof rules.enabled !== "boolean") fail(`${COMMIT_RULES_PATH} enabled must be true or false`);
  const asRegExp = (source, label) => {
    if (typeof source !== "string") fail(`${COMMIT_RULES_PATH} ${label} must be a regular expression string`);
    try {
      return new RegExp(source);
    } catch {
      fail(`${COMMIT_RULES_PATH} ${label} is not a valid regular expression: ${source}`);
    }
  };
  if ("subjectPattern" in rules) asRegExp(rules.subjectPattern, "subjectPattern");
  if ("maxSubjectLength" in rules && !(Number.isInteger(rules.maxSubjectLength) && rules.maxSubjectLength > 0)) {
    fail(`${COMMIT_RULES_PATH} maxSubjectLength must be a positive integer`);
  }
  if ("forbid" in rules) {
    if (!Array.isArray(rules.forbid)) fail(`${COMMIT_RULES_PATH} forbid must be an array of regular expression strings`);
    rules.forbid.forEach((source, index) => asRegExp(source, `forbid[${index}]`));
  }
  return rules;
}

function ensureCommitRules() {
  const rules = loadCommitRules();
  if (rules) pass(`${COMMIT_RULES_PATH} is valid (${rules.enabled ? "enabled" : "disabled"})`);
}

const GIT_GENERATED_SUBJECT = /^(Merge (branch|branches|pull request|remote-tracking branch|tag|commit|lane) |Revert ")/;

function commitMsg(messageFile) {
  if (!messageFile) fail("usage: node scripts/framework-check.mjs commit-msg <message-file>");
  const rules = loadCommitRules();
  if (!rules || !rules.enabled) return;
  // The hook sees the message before git cleans it up. With `git commit -v` (or commit.verbose)
  // it ends in a scissors line followed by the staged diff, whose lines are code, not message,
  // so forbid rules matched the code being committed (#107). Cut there, and drop comment lines
  // in git's own comment character.
  const configured = gitCapture(["config", "core.commentChar"]);
  const comment = configured && configured !== "auto" ? configured : "#";
  const raw = readFileSync(messageFile, "utf8").split(/\r?\n/);
  const scissors = raw.findIndex((line) => line.startsWith(comment) && / -+ >8 -+$/.test(line));
  const lines = (scissors === -1 ? raw : raw.slice(0, scissors)).filter((line) => !line.startsWith(comment));
  while (lines.length > 0 && lines[0].trim() === "") lines.shift();
  const subject = lines[0] ?? "";
  if (GIT_GENERATED_SUBJECT.test(subject)) return;
  const problems = [];
  if (rules.subjectPattern !== undefined && !new RegExp(rules.subjectPattern).test(subject)) {
    problems.push(`subjectPattern ${rules.subjectPattern} does not match the first line: "${subject}"`);
  }
  if (rules.maxSubjectLength !== undefined && subject.length > rules.maxSubjectLength) {
    problems.push(`maxSubjectLength ${rules.maxSubjectLength}: the first line has ${subject.length} characters: "${subject}"`);
  }
  for (const source of rules.forbid ?? []) {
    const pattern = new RegExp(source);
    const line = lines.find((entry) => pattern.test(entry));
    if (line !== undefined) problems.push(`forbid ${source} matches the line: "${line}"`);
  }
  if (problems.length === 0) return;
  console.error(`[commit-msg] Commit blocked by ${COMMIT_RULES_PATH}:`);
  for (const problem of problems) console.error(`[commit-msg]   ${problem}`);
  console.error("[commit-msg] Your message is kept in .git/COMMIT_EDITMSG: fix it and commit again.");
  process.exit(1);
}

// core.hooksPath relative to the top of the working tree, where git runs hooks from.
function harnessHooksPath() {
  const prefix = gitCapture(["rev-parse", "--show-prefix"]);
  if (prefix === null) fail("hooks: not a git repository — run git init first");
  return `${prefix}${HOOKS_DIR}`;
}

function hooksInstall() {
  const target = harnessHooksPath();
  const hooks = HOOK_FILES.map((name) => `${HOOKS_DIR}/${name}`);
  const missing = hooks.filter((hook) => !existsSync(hook));
  if (missing.length > 0) fail(`hooks-install: ${missing.join(", ")} missing — restore with harness-upgrade`);
  const chain = `call the harness hook from yours instead: add the line  "${target}/pre-commit" || exit 1  to your pre-commit hook`;
  const current = gitCapture(["config", "--get", "core.hooksPath"]);
  if (current === target) {
    pass(`Pre-commit hook already installed (core.hooksPath = ${target})`);
    return;
  }
  if (current) {
    fail(`hooks-install: core.hooksPath already points at ${current}, and it will not be replaced. To keep those hooks, ${chain}`);
  }
  // With core.hooksPath set, git stops running the default folder's hooks: never switch the
  // user's own hooks off without saying so.
  const defaultDir = gitCapture(["rev-parse", "--git-path", "hooks"]);
  const own = defaultDir && existsSync(defaultDir) ? readdirSync(defaultDir).filter((name) => !name.endsWith(".sample")) : [];
  if (own.length > 0) {
    fail(`hooks-install: ${defaultDir} has hooks of your own (${own.join(", ")}) that core.hooksPath would switch off. To keep them, ${chain}`);
  }
  for (const hook of hooks) chmodSync(hook, 0o755); // git skips a hook that is not executable on Linux and macOS
  const set = spawnSync("git", ["config", "--local", "core.hooksPath", target], { encoding: "utf8" });
  if (set.error || (set.status ?? 1) !== 0) fail(`hooks-install: git config failed: ${set.stderr ?? set.error}`);
  pass(`Installed the harness hooks: core.hooksPath = ${target}; every commit now runs npm run lint and npm run check-arch and the rules in ${COMMIT_RULES_PATH} (when enabled), and a push to the default branch is refused. Remove them with npm run hooks-uninstall`);
}

function hooksUninstall() {
  const target = harnessHooksPath();
  const current = gitCapture(["config", "--local", "--get", "core.hooksPath"]);
  if (current === null) {
    pass("The harness pre-commit hook is not installed — nothing to do");
    return;
  }
  if (current !== target) {
    pass(`core.hooksPath points at ${current}, not the harness hooks — left unchanged`);
    return;
  }
  spawnSync("git", ["config", "--local", "--unset", "core.hooksPath"]);
  pass("Removed the harness pre-commit hook: git uses its default hooks folder again");
}

// Files the harness itself writes during a feature cycle (activate, verify-feature,
// session traces, progress notes). They may be uncommitted when verify-feature runs:
// they record the verification, they are not what is being verified (feat-030, D-041).
// A review file (feat-066) records a review of the code, so it is bookkeeping too.
const BOOKKEEPING_PATHS = [
  ".harness/state/",
  ".harness/logs/",
  ".harness/traces/",
  ".harness/trails/",
  ".harness/reviews/",
  "progress/",
  "PROGRESS.md",
  "progress.md",
  "claude-progress.md",
  "session-handoff.md",
];

function isBookkeepingPath(file) {
  return BOOKKEEPING_PATHS.some((entry) => (entry.endsWith("/") ? file.startsWith(entry) : file === entry));
}

// Uncommitted paths (modified, staged, deleted, renamed or untracked-not-ignored) under the
// current directory, relative to it, minus harness bookkeeping. null outside a git repository.
// Scoped to the current directory so an adopter inside a larger repository is judged on its
// own files only.
function uncommittedCodePaths() {
  const prefix = gitCapture(["rev-parse", "--show-prefix"]);
  if (prefix === null) return null;
  const result = spawnSync("git", ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", "."], { encoding: "utf8" });
  if (result.error || (result.status ?? 1) !== 0) return null;
  const entries = (result.stdout ?? "").split("\0");
  const paths = [];
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (entry.length < 4) continue;
    paths.push(entry.slice(3));
    // -z prints a rename or copy as "XY <new>\0<old>"; the old path is the next entry.
    if (/[RC]/.test(entry.slice(0, 2))) {
      i += 1;
      if (entries[i]) paths.push(entries[i]);
    }
  }
  return [...new Set(paths.map((file) => (prefix && file.startsWith(prefix) ? file.slice(prefix.length) : file)))]
    .filter((file) => !isBookkeepingPath(file) && !(file === QUALITY_FILE && onlyQualityBlockChanged()))
    .sort();
}

// The gate itself writes the block, so a document that differs from the last commit only there is
// bookkeeping; what a person writes in it is not.
function onlyQualityBlockChanged() {
  const committed = gitCapture(["show", `HEAD:./${QUALITY_FILE}`]);
  const written = (text) => withoutQualityBlock(text).replace(/\n$/, ""); // gitCapture drops the last line break
  return committed !== null && existsSync(QUALITY_FILE) && written(committed) === written(readText(QUALITY_FILE));
}

function printPathList(paths, limit = 10) {
  for (const file of paths.slice(0, limit)) console.log(`         ${file}`);
  if (paths.length > limit) console.log(`         ...and ${paths.length - limit} more`);
}

// A fingerprint of what verify-feature runs for a feature. The repair hint is advice, not a
// check, so editing it does not make evidence stale.
function featureChecksHash(feature) {
  const checks = (feature.layers ?? []).map((layer) => ({
    label: layer.label,
    cmd: layer.cmd,
    required: layer.required !== false,
    // Captures change what the gate checks (feat-044), but only layers that declare them hash
    // them, so evidence recorded before captures existed does not go stale.
    ...(layer.captures !== undefined ? { captures: layer.captures } : {}),
  }));
  return createHash("sha256").update(JSON.stringify(checks)).digest("hex").slice(0, 16);
}

function parseEvidence(feature) {
  if (typeof feature.evidence !== "string") return null;
  try {
    const parsed = JSON.parse(feature.evidence);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null; // older evidence is a plain string
  }
}

// A passing feature whose declared layers changed after it was verified. Evidence recorded
// before feat-030 carries no checksHash and is never reported stale.
function hasStaleEvidence(feature) {
  if (getFeatureState(feature) !== "passing") return false;
  const evidence = parseEvidence(feature);
  return typeof evidence?.checksHash === "string" && evidence.checksHash !== featureChecksHash(feature);
}

// A passing state must come from the gate (feat-049, D-056): "MUST NOT mark a feature as
// passing manually" was prose only, and a hand-edited shard is valid to arch-006. Accepted:
// gate evidence (commit, checksHash, layers) backed by its trail when bound, or the gate's
// older formats. It stops shortcuts, not forgery: a copied old summary or a forged trail passes.
const LEGACY_EVIDENCE_PREFIX = "All verification layers passed via";

function verifyFeatureTrails() {
  const dir = ".harness/trails";
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => /-verify-feature-.+\.json$/.test(name))
    .map((name) => {
      try {
        return JSON.parse(readFileSync(path.join(dir, name), "utf8"));
      } catch {
        return null;
      }
    })
    .filter((trail) => trail && typeof trail.feature === "string");
}

function gateEvidenceProblem(feature, trails, oldestTrail) {
  const evidence = parseEvidence(feature);
  if (evidence && Array.isArray(evidence.layers) && typeof evidence.checksHash === "string" && typeof evidence.commit === "string") {
    if (evidence.bound !== true) return null; // --allow-dirty: recorded by the gate, no trail by design
    if (oldestTrail && typeof evidence.timestamp === "string" && evidence.timestamp < oldestTrail) return null; // before trails existed
    const backed = trails.some((trail) => trail.feature === feature.id && trail.commit === evidence.commit && trail.checksHash === evidence.checksHash);
    return backed ? null : `its evidence names commit ${evidence.commit}, but no verify-feature trail in .harness/trails/ records that pass`;
  }
  const legacy = typeof evidence?.summary === "string" ? evidence.summary : feature.evidence;
  if (typeof legacy === "string" && legacy.startsWith(LEGACY_EVIDENCE_PREFIX)) return null; // the gate's older formats
  return "its evidence was not written by verify-feature";
}

function ensureGateEvidence() {
  const { features } = loadFeaturesWithState();
  const trails = verifyFeatureTrails();
  const oldestTrail = trails.map((trail) => trail.recorded_at).filter((stamp) => typeof stamp === "string").sort()[0];
  const problems = features
    .filter((feature) => getFeatureState(feature) === "passing")
    .map((feature) => [feature.id, gateEvidenceProblem(feature, trails, oldestTrail)])
    .filter(([, problem]) => problem)
    .map(([id, problem]) => `${id} is passing, but ${problem}. Only the gate marks a feature passing: run node scripts/framework-check.mjs verify-feature ${id} (npm run verify-feature -- ${id})`);
  if (problems.length > 0) fail(problems.join("\n       "));
  const passing = features.filter((feature) => getFeatureState(feature) === "passing").length;
  if (passing > 0) pass(`Every passing feature carries evidence from verify-feature (${passing})`);
}

function warnStaleEvidence() {
  const { features } = loadFeaturesWithState();
  for (const feature of features.filter(hasStaleEvidence)) {
    console.log(
      `[WARN] ${feature.id} is passing, but its verification layers changed after it was verified — re-run: node scripts/framework-check.mjs verify-feature ${feature.id}`,
    );
  }
}

// ---- Evidence matches the commit a pull request merges (feat-055, D-065) ---------------
// verify-feature binds evidence to a commit, but nothing stopped code from changing after it.
// evidence-check runs at the pull request: every feature that became passing on the branch must
// have evidence for a commit after which the branch changed only bookkeeping.

// After the gate, AGENTS.md requires README.md and the quality document to change too.
const POST_GATE_PATHS = ["README.md", "docs/quality-document.md"];

function isEvidenceBookkeeping(file) {
  return isBookkeepingPath(file) || POST_GATE_PATHS.includes(file);
}

const DEFAULT_BASE_REFS = ["origin/HEAD", "origin/master", "origin/main", "master", "main"];

// The merge-base of HEAD with the first default-branch ref that exists, or null.
function findDefaultBase() {
  for (const ref of DEFAULT_BASE_REFS) {
    if (gitCapture(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]) === null) continue;
    const base = gitCapture(["merge-base", ref, "HEAD"]);
    if (base) return { ref, base };
  }
  return null;
}

function resolveEvidenceBase(explicitBase) {
  const candidates = explicitBase ? [explicitBase] : DEFAULT_BASE_REFS;
  for (const ref of candidates) {
    if (gitCapture(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]) === null) continue;
    const base = gitCapture(["merge-base", ref, "HEAD"]);
    if (base) return { ref, base };
    if (explicitBase) fail(`evidence-check: ${ref} shares no history with HEAD — fetch full history (fetch-depth: 0 in CI)`);
  }
  if (explicitBase) fail(`evidence-check: base ${explicitBase} is not a commit in this repository`);
  fail("evidence-check: cannot find the base branch (tried origin/HEAD, origin/master, origin/main, master, main) — pass --base <ref>");
}

// A feature's state at a commit, read from its shard there; no shard means planned.
function featureStateAtCommit(commit, featureId) {
  const content = gitCapture(["show", `${commit}:./${featureStateDir}/${featureId}.json`]);
  if (content === null) return "planned";
  try {
    return getFeatureState(JSON.parse(content)) ?? "planned";
  } catch {
    return "planned";
  }
}

// Files touched by the branch's own commits after `commit`: non-merge commits reachable from
// HEAD but not from `commit` nor the base. Merging the base in, and the merge commit a pull
// request's CI checks out, bring no change of the branch's own — but a merge commit can hold
// changes made by hand (conflict resolution, merge --no-commit plus edits), which --no-merges
// missed (#124). --remerge-diff lists exactly those: what differs from git's automatic merge.
// Paths come unquoted (core.quotePath=false), so a non-ASCII bookkeeping file is matched as itself.
function filesChangedAfter(commit, base) {
  const range = ["--name-only", "--relative", "--format=", `${commit}..HEAD`, `^${base}`];
  const output = gitCapture(["-c", "core.quotePath=false", "log", "--no-merges", ...range]);
  if (output === null) return null;
  let merged = gitCapture(["-c", "core.quotePath=false", "log", "--merges", "--remerge-diff", ...range]);
  if (merged === null) {
    console.log("NOTE: this git has no --remerge-diff (git 2.36+): changes made inside merge commits are not checked");
    merged = "";
  }
  return [...new Set(`${output}\n${merged}`.split(/\r?\n/).map((line) => line.trim()).filter(Boolean))].sort();
}

function evidenceCheck(args) {
  let explicitBase = null;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--base") {
      explicitBase = args[index + 1];
      if (!explicitBase) fail("evidence-check --base requires a ref");
      index += 1;
    } else {
      fail(`unknown evidence-check option ${args[index]} (expected --base <ref>)`);
    }
  }
  if (gitCapture(["rev-parse", "--show-prefix"]) === null) fail("evidence-check needs a git repository");
  const { ref, base } = resolveEvidenceBase(explicitBase);
  const { features } = loadFeaturesWithState();
  const newlyPassing = features.filter(
    (feature) => getFeatureState(feature) === "passing" && featureStateAtCommit(base, feature.id) !== "passing",
  );
  console.log(`Base: ${ref} (merge-base ${base.slice(0, 7)})`);
  if (newlyPassing.length === 0) {
    pass("No feature became passing on this branch — nothing to check");
    return;
  }
  const problems = [];
  for (const feature of newlyPassing) {
    const evidence = parseEvidence(feature);
    const rerun = `rerun npm run verify-feature -- ${feature.id} on a committed tree`;
    if (!evidence || typeof evidence.commit !== "string" || evidence.bound !== true) {
      problems.push(`${feature.id}: its evidence is not bound to a commit (recorded outside git or with --allow-dirty) — ${rerun}`);
      continue;
    }
    const known = gitCapture(["rev-parse", "--verify", "--quiet", `${evidence.commit}^{commit}`]);
    if (known === null || spawnSync("git", ["merge-base", "--is-ancestor", known, "HEAD"]).status !== 0) {
      problems.push(`${feature.id}: evidence commit ${evidence.commit} is not an ancestor of HEAD — ${rerun}`);
      continue;
    }
    const changed = filesChangedAfter(known, base);
    if (changed === null) fail(`evidence-check: git log failed for ${feature.id}`);
    const code = changed.filter((file) => !isEvidenceBookkeeping(file));
    if (code.length > 0) {
      problems.push(
        `${feature.id}: changed after its evidence commit ${evidence.commit} — ${rerun}:\n${code.map((file) => `         ${file}`).join("\n")}`,
      );
    }
    // The review the gate checked is committed with the feature, still settled (feat-066).
    // Evidence from before feat-066 has no review field; review: skipped was a person's call.
    if (evidence.review && typeof evidence.review === "object") {
      const file = reviewPath(feature.id);
      const text = gitCapture(["show", `HEAD:./${file}`]);
      const unsettled = text === null ? null : unsettledReview(file, parseReview(text));
      if (text === null) problems.push(`${feature.id}: ${file} is not committed — commit the review with the feature`);
      else if (unsettled) problems.push(`${feature.id}: ${unsettled.map((line) => line.trim()).join(" ")}`);
    }
  }
  if (problems.length > 0) {
    fail(`evidence does not match the code this branch merges:\n       ${problems.join("\n       ")}`);
  }
  pass(`Evidence matches the merged code for ${newlyPassing.map((feature) => feature.id).join(", ")}`);
}

// ---- An independent review in a fresh context (feat-066, D-075) -----------------------
// The agent that wrote a change used to review it too, so its blind spots went through the gate.
// A context that did not write the change (a fresh session, a subagent, a person) reads the
// brief npm run review prints and writes .harness/reviews/<id>.md; lint checks the file's shape
// and verify-feature refuses a feature without one, or with a finding still open.

const REVIEW_DIR = ".harness/reviews";
const REVIEWER_KINDS = ["fresh session", "subagent", "person"];
const REVIEW_FORMAT = [
  "Reviewer: <fresh session|subagent|person>",
  "",
  "## Findings",
  "",
  "- [open] <file:line — what is wrong and why>",
  "(or the single line: none)",
];

function reviewPath(featureId) {
  return `${REVIEW_DIR}/${featureId}.md`;
}

// A review file's reviewer, its findings ({ status, commit, reason, text, line }) and the shape
// problems that make it invalid. Findings are the list items of its "## Findings" section (any
// marker, any indent: a list item never escapes the check), each marked exactly [fixed <commit>],
// [accepted: <reason>] or [open]; a section with no items is the single line none.
function parseReview(text) {
  const lines = normalizeEol(text).split("\n");
  const problems = [];
  const reviewerLine = lines.find((line) => /^Reviewer:/i.test(line));
  const reviewerValue = reviewerLine ? reviewerLine.slice("Reviewer:".length).trim().toLowerCase() : "";
  // The kind alone, or followed by free text after a dash: "person — the maintainer".
  const reviewer = REVIEWER_KINDS.find((kind) => reviewerValue === kind || new RegExp(`^${kind}\\s+[—–-]\\s`).test(reviewerValue)) ?? null;
  if (!reviewerLine) problems.push(`no "Reviewer: <${REVIEWER_KINDS.join("|")}>" line`);
  else if (!reviewer) problems.push(`reviewer "${reviewerLine.slice("Reviewer:".length).trim()}" is not one of: ${REVIEWER_KINDS.join(", ")}`);

  const start = lines.findIndex((line) => /^##\s+Findings\s*$/i.test(line));
  const findings = [];
  if (start === -1) {
    problems.push('no "## Findings" section');
    return { reviewer, findings, problems };
  }
  let end = lines.findIndex((line, index) => index > start && /^#{1,2}\s/.test(line));
  if (end === -1) end = lines.length;
  let noneLine = 0;
  for (let index = start + 1; index < end; index += 1) {
    const item = lines[index].match(/^\s*(?:[-*+]|\d+[.)])\s+(.*)$/);
    const content = (item ? item[1] : lines[index]).trim();
    if (/^none\.?$/i.test(content)) {
      noneLine = index + 1;
      continue;
    }
    if (!item) continue; // blank lines, prose and continuation lines that are not list items
    const fixed = content.match(/^\[fixed\s+([^\]\s]+)\]\s*(.*)$/i);
    const accepted = content.match(/^\[accepted:\s*([^\]]*)\]\s*(.*)$/i);
    const open = content.match(/^\[open\]\s*(.*)$/i);
    const finding = { line: index + 1 };
    if (fixed) {
      Object.assign(finding, { status: "fixed", commit: fixed[1], text: fixed[2].trim() });
      if (!/^[0-9a-f]{7,40}$/i.test(fixed[1])) problems.push(`line ${index + 1}: [fixed] needs the commit that fixed it, as [fixed <commit>]`);
    } else if (accepted) {
      Object.assign(finding, { status: "accepted", reason: accepted[1].trim(), text: accepted[2].trim() });
      if (!finding.reason) problems.push(`line ${index + 1}: [accepted] needs the reason, as [accepted: <reason>]`);
    } else if (open) {
      Object.assign(finding, { status: "open", text: open[1].trim() });
    } else if (/^\[fixed\]/i.test(content)) {
      problems.push(`line ${index + 1}: [fixed] needs the commit that fixed it, as [fixed <commit>]`);
      continue;
    } else if (/^\[accepted\b/i.test(content)) {
      problems.push(`line ${index + 1}: [accepted] needs the reason, as [accepted: <reason>]`);
      continue;
    } else {
      problems.push(`line ${index + 1}: a finding starts with [fixed <commit>], [accepted: <reason>] or [open]`);
      continue;
    }
    findings.push(finding);
  }
  if (noneLine && findings.length > 0) problems.push(`line ${noneLine}: none stands alone; a review with findings does not also say none`);
  if (findings.length === 0 && !noneLine && !problems.some((problem) => problem.startsWith("line "))) problems.push('"## Findings" lists no finding: list them, or write the single line none');
  return { reviewer, findings, problems };
}

// Lint: every review file has the shape verify-feature reads, and names a declared feature.
function ensureReviewFiles() {
  if (!existsSync(REVIEW_DIR)) return;
  const declared = new Set((loadFeatures().features ?? []).map((feature) => feature.id));
  const files = readdirSync(REVIEW_DIR).filter((name) => name.endsWith(".md")).sort();
  const problems = [];
  for (const name of files) {
    const file = `${REVIEW_DIR}/${name}`;
    if (!declared.has(name.slice(0, -3))) problems.push(`${file}: ${name.slice(0, -3)} is not a feature declared in feature_list.json`);
    for (const problem of parseReview(readText(file)).problems) problems.push(`${file}: ${problem}`);
  }
  if (problems.length > 0) fail(`review files are malformed:\n       ${problems.join("\n       ")}`);
  if (files.length > 0) pass(`Review files are well-formed (${files.length})`);
}

// The feature's review as the gate reads it, and why it refuses (lines to print) or null.
function reviewGate(featureId) {
  const file = reviewPath(featureId);
  if (!existsSync(file)) return { problem: [`${file} is missing — ${featureId} has not been reviewed by a context that did not write it`], review: null };
  const review = parseReview(readText(file));
  return { problem: unsettledReview(file, review), review };
}

// Why a parsed review does not let its feature pass (malformed, an open finding, a fixed commit
// that does not exist), as lines to print, or null when every finding is settled.
function unsettledReview(file, review) {
  if (review.problems.length > 0) return [`${file} is not a valid review:`, ...review.problems.map((problem) => `  ${problem}`)];
  const inGit = isGitRepo();
  const unresolved = review.findings.filter((finding) => {
    if (finding.status === "open") return true;
    return finding.status === "fixed" && inGit && gitCapture(["rev-parse", "--verify", "--quiet", `${finding.commit}^{commit}`]) === null;
  });
  if (unresolved.length === 0) return null;
  return [
    `${file} has ${unresolved.length} open finding(s) — mark each [fixed <commit>] or [accepted: <reason>]:`,
    ...unresolved.map((finding) => `  line ${finding.line}: ${finding.text}${finding.status === "fixed" ? ` (fixed in ${finding.commit}, which is not a commit in this repository)` : ""}`),
  ];
}

function sectionOf(markdown, heading) {
  const lines = normalizeEol(markdown).split("\n");
  const start = lines.findIndex((line) => line.trim() === `## ${heading}`);
  if (start === -1) return null;
  const end = lines.findIndex((line, index) => index > start && /^##\s/.test(line));
  return lines.slice(start + 1, end === -1 ? lines.length : end).join("\n").trim();
}

// npm run review -- <id>: everything a reviewer who did not write the change needs, and nothing
// from the author's conversation.
function reviewBrief(featureId) {
  if (!featureId || featureId.startsWith("--")) fail("usage: node scripts/framework-check.mjs review <feature-id>");
  const { features } = loadFeaturesWithState();
  const feature = features.find((item) => item.id === featureId);
  if (!feature) fail(`feature ${featureId} not found in feature_list.json`);
  const file = reviewPath(featureId);
  const out = [
    `=== Review brief: ${feature.id} — ${feature.name ?? ""} (${getFeatureState(feature) ?? "planned"}) ===`,
    "You review a change you did not write. Work from this brief and the repository only: the",
    "author's conversation is not part of the review. Assume the change is wrong until the evidence",
    "says otherwise.",
    "",
    "## Declared behavior",
    feature.behavior ?? "",
    "",
    "## Verification",
    feature.verification ?? "",
    "",
    "## Clarifications",
  ];
  const recorded = feature.clarifications;
  if (Array.isArray(recorded)) {
    for (const entry of recorded) out.push(`- Q: ${entry.question}`, `  A: ${entry.answer} (source: ${entry.source})`);
  } else if (recorded === "skipped") {
    out.push("skipped — activated with --skip-clarify; its questions were never answered");
  } else {
    out.push(recorded === "none" ? "none — nothing was open" : "nothing recorded");
  }
  out.push("", "## Checklist (skills/review/SKILL.md)");
  const skillFile = "skills/review/SKILL.md";
  const checklist = existsSync(skillFile) ? sectionOf(readText(skillFile), "Quick Reference") : null;
  out.push(checklist ?? `${skillFile} ${existsSync(skillFile) ? "has no Quick Reference section" : "is missing"}`);
  out.push(
    "",
    "## Write the review",
    `Write it to ${file}:`,
    "",
    ...REVIEW_FORMAT.map((line) => (line ? `    ${line}` : "")),
    "",
    "Mark every finding [open]. The author fixes or accepts each one and marks it [fixed <commit>] or",
    `[accepted: <reason>]; verify-feature refuses ${featureId} while ${file} is missing or a finding is open.`,
    "",
  );
  const inGit = isGitRepo();
  const uncommitted = inGit ? (uncommittedCodePaths() ?? []) : [];
  if (uncommitted.length > 0) {
    out.push(`NOTE: ${uncommitted.length} uncommitted change(s) are not in the diff below; the author commits them before the review:`);
    for (const changed of uncommitted) out.push(`  ${changed}`);
    out.push("");
  }
  const found = inGit ? findDefaultBase() : null;
  if (!found) {
    out.push("## Diff", inGit ? "No default-branch base found (origin/HEAD, origin/master, origin/main, master, main): no diff to show." : "Not a git repository: no diff to show.");
  } else {
    const diff = spawnSync("git", ["diff", "--relative", `${found.base}..HEAD`], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
    if (diff.error || (diff.status ?? 1) !== 0) fail(`review: git diff failed: ${(diff.stderr ?? diff.error?.message ?? "").trim()}`);
    out.push(`## Diff (git diff ${found.base.slice(0, 7)}..HEAD — the merge-base with ${found.ref})`);
    out.push((diff.stdout ?? "").trimEnd() || "(no committed changes since the merge-base)");
  }
  console.log(out.join(EOL));
}

// ---- Checks scoped to what the change touched (feat-056, D-066) -----------------------
// `npm run check` is this runner mode; the full chain lives in the check-full script. A change
// that touches only documentation runs lint (which validates the README, AGENTS.md rules,
// command surfaces and progress log) and reports every other step as SKIP, never as PASS.

function isDocumentationPath(file) {
  if (file.startsWith("docs/")) return true;
  return file.endsWith(".md") && !file.startsWith("skills/") && !file.startsWith("templates/");
}

// Changed files relative to the current directory: the branch's diff from its merge-base with
// the default branch, plus uncommitted and untracked files. null when no base can be found.
// --no-renames lists a moved file under both paths, so a move out of docs/ or templates/ counts.
function changedFilesForScope() {
  if (gitCapture(["rev-parse", "--show-prefix"]) === null) return null;
  const found = findDefaultBase();
  if (!found) return null;
  const committed = gitCapture(["diff", "--name-only", "--no-renames", "--relative", `${found.base}..HEAD`]);
  const working = gitCapture(["diff", "--name-only", "--no-renames", "--relative", "HEAD"]);
  const untracked = gitCapture(["ls-files", "--others", "--exclude-standard"]);
  if (committed === null || working === null || untracked === null) return null;
  const files = [committed, working, untracked].flatMap((text) => text.split(/\r?\n/)).map((line) => line.trim()).filter(Boolean);
  return { ref: found.ref, files: [...new Set(files)].sort() };
}

// The steps of check-full when it is a plain `&&` chain of `npm run` steps, else null.
function checkFullSteps() {
  let script;
  try {
    script = readJson("package.json").scripts?.["check-full"];
  } catch {
    return null;
  }
  if (typeof script !== "string" || /\|\||;|\||[<>`$]/.test(script)) return null;
  const steps = script.split("&&").map((step) => step.trim());
  return steps.every((step) => /^npm run [\w:-]+$/.test(step)) ? steps : null;
}

function runNpmScript(command, env = process.env) {
  const result = spawnSync(command, { stdio: "inherit", shell: true, env });
  return result.error ? 1 : (result.status ?? 1);
}

function scopedCheck(args) {
  const unknown = args.filter((arg) => arg !== "--full");
  if (unknown.length > 0) fail(`unknown check option ${unknown[0]} (expected --full)`);
  if (!existsSync("package.json") || typeof readJson("package.json").scripts?.["check-full"] !== "string") {
    fail('check needs a "check-full" script in package.json holding the full chain (see docs/USAGE.md)');
  }
  let reason = null;
  if (args.includes("--full")) reason = "--full";
  else if (process.env.HARNESS_CHECK_FULL === "1") reason = "HARNESS_CHECK_FULL=1";
  else if (process.env.HARNESS_CHECK_FULL === "gate") reason = "HARNESS_CHECK_FULL=gate";
  const steps = checkFullSteps();
  const scope = reason ? null : changedFilesForScope();
  if (!reason) {
    if (!scope) reason = "no default-branch base to compare with";
    else if (scope.files.length === 0) reason = "no changed files";
    else if (!scope.files.every(isDocumentationPath)) reason = `${scope.files.filter((file) => !isDocumentationPath(file)).length} non-documentation file(s) changed`;
    else if (!steps || !steps.includes("npm run lint")) reason = "check-full is not a plain chain of npm run steps with npm run lint";
  }
  if (reason) {
    console.log(`=== check scope: full (${reason}) — running npm run check-full ===`);
    // --full reaches the e2e step too, which otherwise runs the adoption matrix only for a
    // change that touches adoption (feat-075).
    process.exit(runNpmScript("npm run check-full", args.includes("--full") ? { ...process.env, HARNESS_CHECK_FULL: "1" } : process.env));
  }
  const skipped = steps.filter((step) => step !== "npm run lint");
  console.log(`=== check scope: docs-only change (${scope.files.length} file(s) against ${scope.ref}) — running npm run lint; ${skipped.length} other step(s) SKIP ===`);
  const status = runNpmScript("npm run lint");
  if (status !== 0) process.exit(status);
  for (const step of skipped) console.log(`[SKIP] ${step} — docs-only change (not verified)`);
  console.log(`=== check: lint passed; ${skipped.length} step(s) skipped for a docs-only change and not verified — npm run check -- --full runs them ===`);
}

// The framework's own workflow and the one it ships run evidence-check on pull requests
// (feat-055). Only checked here: an adopter's ci.yml is theirs and never rewritten.
function ensureCiRunsEvidenceCheck() {
  if (!isFrameworkRepository()) return;
  for (const file of [".github/workflows/ci.yml", "templates/ci.yml"]) {
    if (!existsSync(file)) fail(`${file} is missing`);
    const text = readText(file);
    if (!/^\s*pull_request\s*:/m.test(text)) fail(`${file} must run on pull_request`);
    if (!/npm run evidence-check\b/.test(text)) fail(`${file} must run npm run evidence-check on pull requests`);
    if (!/fetch-depth:\s*0\b/.test(text)) fail(`${file} must check out full history (fetch-depth: 0) for evidence-check`);
  }
  pass("CI workflows run evidence-check on pull requests");
}

function verifyFeature(featureId, { allowDirty = false, skipReview = false } = {}) {
  if (!featureId) {
    fail("usage: node scripts/framework-check.mjs verify-feature <feature-id> [--allow-dirty] [--skip-review]");
  }

  console.log(`=== Verifying feature: ${featureId} ===`);
  console.log("");

  const { features } = loadFeaturesWithState();
  const feature = features.find((item) => item.id === featureId);
  if (!feature) {
    console.log(`[FAIL] Feature ${featureId} not found in feature_list.json`);
    process.exit(1);
  }

  console.log(`Feature: ${feature.name}`);
  console.log("");

  const layerResults = [];
  // A failure changes no state; whatever ended the attempt, it stays in the local log for the
  // session note (feat-081).
  let refusal;
  let review;
  process.once("exit", (code) => {
    if (code !== 0) recordFailedAttempt(featureId, { refusal, layers: layerResults, review });
  });
  const giveUp = (reason) => {
    refusal = reason;
    console.log("");
    console.log(`=== Feature ${featureId}: VERIFICATION FAILED ===`);
    process.exit(1);
  };

  // With no layers the loop below never runs and nothing is verified, yet "passing" was recorded (#109).
  if (!Array.isArray(feature.layers) || feature.layers.length === 0) {
    console.log(`[FAIL] Feature ${featureId} declares no verification layers — nothing to verify`);
    console.log("Declare at least one layer for it in feature_list.json (npm run typecheck checks the shape).");
    giveUp("it declares no verification layers");
  }

  const unmet = (feature.dependencies ?? []).filter((dependencyId) => {
    const dependency = features.find((item) => item.id === dependencyId);
    return !dependency || getFeatureState(dependency) !== "passing";
  });
  if (unmet.length > 0) {
    console.log(`[FAIL] Feature ${featureId} has unmet dependencies: ${unmet.join(", ")}`);
    console.log("Complete and verify the dependency features first.");
    giveUp(`unmet dependencies: ${unmet.join(", ")}`);
  }
  const stale = (feature.dependencies ?? []).filter((dependencyId) =>
    hasStaleEvidence(features.find((item) => item.id === dependencyId)),
  );
  if (stale.length > 0) {
    console.log(`[FAIL] Feature ${featureId} depends on features whose verification layers changed after they passed: ${stale.join(", ")}`);
    console.log(`Re-verify them first: ${stale.map((id) => `verify-feature ${id}`).join(", ")}`);
    giveUp(`dependencies with stale evidence: ${stale.join(", ")}`);
  }

  // A context that did not write the change reviewed it (feat-066, D-075).
  // The parsed review is kept for the evidence: a layer may rewrite the bookkeeping file later.
  const { problem: reviewProblem, review: checkedReview } = skipReview ? { problem: null, review: null } : reviewGate(featureId);
  if (reviewProblem) {
    console.log(`[FAIL] ${reviewProblem[0]}`);
    for (const line of reviewProblem.slice(1)) console.log(`       ${line}`);
    console.log("");
    console.log(`Get a review from a context that did not write the change: run npm run review -- ${featureId} and give`);
    console.log(`its output to a fresh session, a subagent or a person, who writes ${reviewPath(featureId)}.`);
    console.log(`A person may pass the gate without one: verify-feature ${featureId} --skip-review (recorded as review: skipped).`);
    giveUp(reviewProblem[0]);
  }
  review = skipReview ? "skipped" : { file: reviewPath(featureId), reviewer: checkedReview.reviewer };

  // Evidence names a commit, so the commit must hold the code that passed (feat-030, D-041).
  const uncommittedBefore = uncommittedCodePaths();
  if (uncommittedBefore === null) {
    console.log("NOTE: not a git repository — evidence will be recorded unbound (no commit to tie it to)");
    console.log("");
  } else if (uncommittedBefore.length > 0 && !allowDirty) {
    console.log(`[FAIL] ${uncommittedBefore.length} uncommitted change(s) outside harness bookkeeping — evidence must name the commit that holds the verified code:`);
    printPathList(uncommittedBefore);
    console.log("");
    console.log("Commit the feature's code and docs first, then re-run verify-feature. The state shard and");
    console.log("progress notes it writes are bookkeeping: they may stay uncommitted and go in the next commit.");
    console.log("To record evidence for uncommitted code anyway (marked bound: false), add --allow-dirty.");
    printCaptureFolderHint(feature, uncommittedBefore);
    giveUp(`${uncommittedBefore.length} uncommitted change(s)`);
  }

  // The commit the layers test. Read after them, a commit made meanwhile (by a layer, or from
  // another terminal) would be named in the evidence though no layer tested it (#106).
  const headBefore = uncommittedBefore === null ? null : gitCapture(["rev-parse", "HEAD"]);
  const skippedLayers = [];
  const logDir = verificationLogDir(featureId);
  for (const [index, layer] of feature.layers.entries()) {
    console.log(`--- ${layer.label} ---`);
    console.log(`Running: ${layer.cmd}`);
    const product = !isFrameworkRepository() && /^npm (?:run )?test$/.test(layer.cmd.trim()) ? productTest() : null;
    if (product && product.cmd && !product.chained && !product.runtime) {
      // An existing project's own npm test may not include the harness wrapper.
      ensureFeatureGraph();
      ensureLaneWipContract();
      pass(GRAPH_PASS);
    }
    const productCommand = product?.cmd || (layer.cmd === "npm run e2e" ? productTest(".", "e2e").cmd : "");
    if (productCommand) console.log(`Product command: ${productCommand}`);
    console.log("");

    // Each layer's output goes to a local, gitignored log, so a failure can be read in full
    // and a pass can be audited; the evidence names the log, the command and the duration.
    const logFile = `${logDir}/${String(index + 1).padStart(2, "0")}-${slugify(layer.label)}.log`;
    const started = Date.now();
    // A gate never scopes npm run check: a Layer 3 of npm run check runs every step (feat-056).
    // The adoption matrix alone keeps its scope, running only for a change that touches adoption;
    // CI runs it on every pull request (feat-075, D-080). And a gate
    // started from inside a `node --test` run must not pass on its NODE_TEST_CONTEXT, which
    // makes every `node --test` a layer runs skip its files and exit 0 (#101).
    const layerEnv = { ...process.env, HARNESS_CHECK_FULL: "gate" };
    delete layerEnv.NODE_TEST_CONTEXT;
    // ./init.sh's CW_INIT_SH makes the layers skip and only warn; a gate never does (feat-076).
    delete layerEnv.CW_INIT_SH;
    const run = spawnSync(layer.cmd, {
      encoding: "utf8",
      stdio: ["inherit", "pipe", "pipe"],
      shell: true,
      env: layerEnv,
      maxBuffer: 256 * 1024 * 1024,
    });
    const durationMs = Date.now() - started;
    const stdout = run.stdout ?? "";
    const stderr = run.stderr ?? "";
    writeFileSync(logFile, `$ ${layer.cmd}${EOL}${EOL}${stdout}${stderr ? `${EOL}--- stderr ---${EOL}${stderr}` : ""}`, "utf8");
    if (stderr) process.stderr.write(stderr); // stderr stayed visible before logs existed; keep it so

    const outputLines = stdout.split(/\r?\n/);
    if (outputLines.includes(`PASS: ${GRAPH_PASS}`)) pass(GRAPH_PASS);
    const emptySuite = outputLines.some(reportsNoPassingTests);
    if (emptySuite) outputLines.push("[SKIP] No product test passed — check test discovery and skipped tests.");
    const skips = outputLines.filter((line) => line.includes("[SKIP]"));
    const reportedSkip = skips.length > 0;
    // A required layer must not be allowed to go from "nothing ran" to feature state
    // "passing" (2026-09-08 external review, finding H01 — see DECISIONS.md).
    // The graph validates harness state only. It cannot satisfy the runtime layer (D-082).
    const productSkipped = product && (!product.cmd || skips.some((line) => /^\s*\[SKIP\] Product tests\b/.test(line)));
    const e2eSkipped = layer.cmd === "npm run e2e" && skips.some((line) => /^\s*\[SKIP\] (?:No end-to-end tests configured|Adoption matrix|e2e skipped)/.test(line));
    const vacuousSkip = emptySuite || productSkipped || e2eSkipped
      || isVacuousSkip(outputLines.filter((line) => line.trim() !== `PASS: ${GRAPH_PASS}`));
    const isRequired = layer.required !== false;

    if (!run.error && run.status === 0 && !(vacuousSkip && isRequired)) {
      const captured = layer.captures ? collectCaptures(layer.captures, started, `${logDir}/captures/${String(index + 1).padStart(2, "0")}-${slugify(layer.label)}`) : null;
      if (captured && captured.length === 0) {
        layerResults.push({ label: layer.label, cmd: layer.cmd, result: "FAIL", skipReported: reportedSkip, durationMs, log: logFile, captures: [] });
        console.log("");
        console.log(`  [FAIL] ${layer.label} (${formatDuration(durationMs)}) — it declares captures (${layer.captures.join(", ")}) but this run wrote none`);
        console.log(`  Full output: ${logFile}`);
        console.log("  Make the layer's command write its screenshots there (for example Playwright's screenshot: \"on\"), or fix the captures globs.");
        giveUp();
      }
      if (reportedSkip) skippedLayers.push(layer.label);
      const result = vacuousSkip ? "SKIP" : "PASS";
      layerResults.push({ label: layer.label, cmd: layer.cmd, result, skipReported: reportedSkip, durationMs, log: logFile, ...(productCommand && !vacuousSkip ? { productCommand } : {}), ...(captured ? { captures: captured } : {}) });
      console.log("");
      console.log(`  [${result}] ${layer.label} (${formatDuration(durationMs)})`);
      for (const line of skips) console.log(`    ${line.trim()}`);
      if (captured) {
        console.log(`  Captures (${captured.length}) — open each one and compare it to the feature's declared behavior before reporting it done:`);
        for (const capture of captured) console.log(`    ${capture.path}`);
      }
      console.log("");
    } else {
      const tail = `${stdout}${stderr}`.trimEnd().split(/\r?\n/).slice(-30);
      if (tail.length > 0 && tail.join("").trim()) {
        console.log("Last lines of output:");
        for (const line of tail) console.log(`  ${line}`);
      }
      console.log("");
      if (!run.error && run.status === 0 && vacuousSkip && isRequired) {
        layerResults.push({ label: layer.label, cmd: layer.cmd, result: "FAIL", skipReported: true, durationMs, log: logFile });
        console.log(`  [FAIL] ${layer.label} (${formatDuration(durationMs)}) — required layer reported only SKIP, nothing was verified`);
        console.log(`  Full output: ${logFile}`);
        console.log("");
        if (emptySuite) console.log(`  ${outputLines.at(-1)}`);
        else if (product) console.log(`  Product tests — ${product.skip ?? "connect a test suite that runs tests in package.json."}`);
        else if (layer.cmd === "npm run e2e") console.log('  Connect the "e2e" script in package.json to the project’s end-to-end tests.');
        else console.log(`  To mark this layer optional instead of required, set "required": false on it in feature_list.json.`);
      } else {
        layerResults.push({ label: layer.label, cmd: layer.cmd, result: "FAIL", skipReported: reportedSkip, durationMs, log: logFile });
        console.log(`  [FAIL] ${layer.label} (${formatDuration(durationMs)}) — full output: ${logFile}`);
      }
      console.log("");
      if (layer.repair) {
        console.log(`Repair hint: ${layer.repair}`);
      }
      giveUp();
    }
  }

  const headAfter = uncommittedBefore === null ? null : gitCapture(["rev-parse", "HEAD"]);
  if (headBefore !== headAfter) {
    console.log(`[FAIL] HEAD moved from ${headBefore?.slice(0, 7) ?? "nothing"} to ${headAfter?.slice(0, 7) ?? "nothing"} while the layers ran — the evidence would name a commit no layer tested`);
    console.log("Stop committing while the gate runs (or keep layers from committing), then re-run verify-feature.");
    giveUp("HEAD moved while the layers ran");
  }

  // A layer that writes files (a formatter, a generated file, a coverage report that is not
  // ignored) leaves a tree the recorded commit does not contain.
  const uncommittedAfter = uncommittedBefore === null ? null : uncommittedCodePaths();
  if (uncommittedAfter !== null && uncommittedAfter.length > 0 && !allowDirty) {
    console.log(`[FAIL] The verification layers left ${uncommittedAfter.length} uncommitted change(s) outside harness bookkeeping:`);
    printPathList(uncommittedAfter);
    console.log("");
    console.log("The recorded commit would not match the verified tree. Commit the files, add generated");
    console.log("output to .gitignore, or stop the layer from writing them; then re-run verify-feature.");
    printCaptureFolderHint(feature, uncommittedAfter);
    giveUp(`the layers left ${uncommittedAfter.length} uncommitted change(s)`);
  }

  const optionalSkip = layerResults.some((layer) => layer.result === "SKIP");
  console.log(`=== Feature ${featureId}: ${optionalSkip ? "REQUIRED LAYERS PASS" : "ALL LAYERS PASS"} ===`);
  if (skippedLayers.length > 0) {
    console.log(`Note: these layers reported SKIP inside a passing run: ${skippedLayers.join(", ")}`);
  }
  const skipNote = skippedLayers.length > 0 ? ` (SKIP reported in: ${skippedLayers.join(", ")})` : "";
  const commit = tryGit("rev-parse --short HEAD");
  const dirty = uncommittedAfter === null || uncommittedBefore.length > 0 || uncommittedAfter.length > 0;
  const bound = !dirty;
  let boundNote = "";
  if (uncommittedAfter === null) {
    boundNote = " — unbound: not a git repository";
  } else if (dirty) {
    boundNote = " — unbound: verified with uncommitted changes (--allow-dirty)";
    console.log("Note: evidence recorded with bound: false — the commit it names does not hold all of the verified code");
  }
  const evidence = JSON.stringify({
    summary: `All ${optionalSkip ? "required " : ""}verification layers passed via node scripts/framework-check.mjs verify-feature${skipNote}${boundNote}`,
    timestamp: new Date().toISOString(),
    commit,
    dirty,
    bound,
    checksHash: featureChecksHash(feature),
    layers: layerResults,
    review,
  });
  if (skipReview) console.log("Note: no fresh-context review — evidence records review: skipped (--skip-review), and the session brief shows it");
  recordFeaturePass(featureId, evidence);
  console.log(`Evidence recorded in ${featureStatePath(featureId)}`);
  // The trail the end-of-session steps ask for, written by the gate itself: across five
  // passing eval trials agents never ran `npm run vcr` for it (feat-034, D-045).
  if (bound) recordTrail("verify-feature", { feature: featureId, commit, checksHash: featureChecksHash(feature) });
}

// Captures (feat-044, D-057): the screenshots, videos or other artifacts a layer's command writes,
// named by globs on the layer. Only files written during this run count (modified at or after
// the layer started, rounded down to the second for coarse file-system clocks), so leftovers
// from an earlier run are never taken as evidence. Each is copied into the gate's local logs and
// recorded by path, sha256 and size. An empty list means the layer wrote none.
function collectCaptures(globs, started, destination) {
  const since = Math.floor(started / 1000) * 1000;
  const patterns = globs.map(globToRegExp);
  const found = new Set();
  for (const glob of globs) {
    const segments = glob.split("/");
    const firstWild = segments.findIndex((segment) => /[*?{]/.test(segment));
    const base = firstWild === -1 ? segments.slice(0, -1).join("/") : segments.slice(0, firstWild).join("/");
    walkFiles(base || ".", (file) => {
      if (patterns.some((pattern) => pattern.test(file)) && statSync(file).mtimeMs >= since) found.add(file);
    });
  }
  rmSync(destination, { recursive: true, force: true });
  return [...found].sort().map((file) => {
    const copy = `${destination}/${file}`;
    mkdirSync(path.dirname(copy), { recursive: true });
    copyFileSync(file, copy);
    const bytes = readFileSync(file);
    return { path: copy, sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length };
  });
}

// Uncommitted files that match a declared capture glob mean the captures folder is not
// gitignored: name the folder, before the layers (leftovers) or after them (this run's files).
function printCaptureFolderHint(feature, uncommitted) {
  const globs = (feature.layers ?? []).flatMap((layer) => layer.captures ?? []).map(globToRegExp);
  const captures = uncommitted.filter((file) => globs.some((glob) => glob.test(file)));
  if (captures.length === 0) return;
  const folders = [...new Set(captures.map((file) => (file.includes("/") ? `${file.slice(0, file.indexOf("/"))}/` : file)))];
  console.log(`Declared captures are among them: add ${folders.join(", ")} to .gitignore — captures are copied into the gate's logs, never committed.`);
}

// Every file under dir, as a "/"-separated path relative to the project root; skips dependency
// and VCS folders and the gate's own logs, where earlier copies of captures live.
function walkFiles(dir, visit) {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = dir === "." ? entry.name : `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (["node_modules", ".git"].includes(entry.name) || rel === ".harness/logs") continue;
      walkFiles(rel, visit);
    } else if (entry.isFile()) {
      visit(rel);
    }
  }
}

// Verification logs are local diagnostics, never committed: the folder ignores itself, so
// adopters need no .gitignore change.
function verificationLogDir(featureId) {
  const dir = `.harness/logs/${featureId}`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(".harness/logs/.gitignore", `*${EOL}`, "utf8");
  return dir;
}

// "Vacuous" means the output holds no evidence of anything actually being checked — only SKIP
// lines, no PASS lines — as opposed to a SKIP for one optional sub-check (e.g. a missing
// toolchain cell) sitting alongside real PASS output. Two conventions report a real pass in this
// codebase: this file's own pass()/fail() helpers print "PASS: <message>" (colon, no brackets)
// for top-level command results, while nested checks (adoption-matrix cells, per-repo verify
// scripts, verify-all) print "[PASS] <message>" (bracket style). A command like "npm run check"
// can legitimately emit only the colon style at its own level while still containing plenty of
// bracket-style [SKIP] lines from nested output — that must not look vacuous.
function isVacuousSkip(lines) {
  return lines.some((line) => line.includes("[SKIP]")) && !lines.some((line) => line.includes("[PASS]") || /^PASS:/.test(line.trim()));
}

function slugify(label) {
  return label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "layer";
}

function formatDuration(ms) {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

function tryGit(args) {
  try {
    return execSync(`git ${args}`, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || "unknown";
  } catch {
    return "unknown";
  }
}

function isGitRepo() {
  try {
    execSync("git rev-parse --git-dir", { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
}

// Git's file lists outgrow the 1 MiB child-output default in large repositories, and the
// overflow (ENOBUFS) used to read as "not a git repository", so checks passed unchecked (#94).
const GIT_MAX_BUFFER = 256 * 1024 * 1024;

// Tracked paths, unquoted (-z), or null outside a git repository. Any other failure throws:
// a listing that could not be read must never look like an empty one.
function listTrackedFiles() {
  if (!isGitRepo()) return null;
  const listed = spawnSync("git", ["ls-files", "-z"], { encoding: "utf8", maxBuffer: GIT_MAX_BUFFER });
  if (listed.error || (listed.status ?? 1) !== 0) {
    throw new Error(`git ls-files failed: ${listed.error?.message ?? (listed.stderr ?? "").trim()}`);
  }
  return listed.stdout.split("\0").filter(Boolean);
}

// ---- Worktree lanes (feat-010, D-017) -----------------------------------
// A lane is a sibling git worktree checked out on branch `lane/<feature-id>`.
// Git's own branch-checkout exclusivity — a branch can only be checked out
// in one worktree at a time — is the coordination primitive; no lock file
// or lease is needed. Args are passed via spawnSync argv arrays (no shell)
// so worktree paths containing spaces are never reinterpreted.

function gitCapture(args) {
  const result = spawnSync("git", args, { encoding: "utf8", maxBuffer: GIT_MAX_BUFFER });
  if (result.error || (result.status ?? 1) !== 0) {
    return null;
  }
  return (result.stdout ?? "").replace(/\r?\n$/, "");
}

function getCurrentBranch() {
  // symbolic-ref (not rev-parse --abbrev-ref) so this resolves on an unborn
  // branch too (a freshly created branch with zero commits) — rev-parse
  // fails with "ambiguous argument 'HEAD'" until the first commit exists.
  return gitCapture(["symbolic-ref", "--short", "HEAD"]) ?? "";
}

function laneFeatureIdFromBranch(branch) {
  const match = /^lane\/(.+)$/.exec(branch ?? "");
  return match ? match[1] : null;
}

function laneBranchName(featureId) {
  return `lane/${featureId}`;
}

function branchExists(branch) {
  const result = spawnSync("git", ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]);
  return (result.status ?? 1) === 0;
}

function findWorktreeForBranch(branch) {
  const list = gitCapture(["worktree", "list", "--porcelain"]) ?? "";
  for (const block of list.split(/\r?\n\r?\n/)) {
    const pathMatch = /^worktree (.+)$/m.exec(block);
    const branchMatch = /^branch refs\/heads\/(.+)$/m.exec(block);
    if (pathMatch && branchMatch && branchMatch[1] === branch) {
      return pathMatch[1];
    }
  }
  return null;
}

function ensureLaneWipContract() {
  const laneFeatureId = laneFeatureIdFromBranch(getCurrentBranch());
  if (!laneFeatureId || !existsSync("feature_list.json")) {
    return;
  }
  const { features } = loadFeaturesWithState();
  const active = features.filter((feature) => getFeatureState(feature) === "active");
  if (active.length === 1 && active[0].id !== laneFeatureId) {
    fail(
      `lane branch lane/${laneFeatureId} owns feature ${laneFeatureId}, but feature_list.json marks ${active[0].id} active — a lane may only activate the feature it is named for`,
    );
  }
}

function repoRoot() {
  const root = gitCapture(["rev-parse", "--show-toplevel"]);
  if (!root) {
    fail("not a git repository — worktree lanes require git");
  }
  return path.resolve(root);
}

function laneWorktreePath(featureId) {
  const root = repoRoot();
  return path.join(path.dirname(root), `${path.basename(root)}-lane-${featureId}`);
}

// The harness's directory inside a worktree: the worktree root plus the harness's path in the
// repository, which is not empty when the harness sits in a subdirectory (a monorepo package).
// The lane's state shard and .env.lane belong there, not at the worktree root (#105).
function laneHarnessDir(worktreeDir) {
  return path.join(worktreeDir, gitCapture(["rev-parse", "--show-prefix"]) ?? "");
}

// ---- Lanes get their own ports and environment (feat-057, D-067) ----------------------
// Each lane reserves a block of ports in a registry in the repository's common git directory,
// which every worktree of the clone shares and which is never committed. The lane's .env.lane
// tells its dev server and database which ports and suffix are its own.

const LANE_PORT_BLOCK = 10;
const DEFAULT_LANE_PORT_BASE = 4100;
const LANE_ENV_FILE = ".env.lane";

function laneCommonDir() {
  const dir = gitCapture(["rev-parse", "--git-common-dir"]);
  if (!dir) fail("not a git repository — worktree lanes require git");
  return path.resolve(dir);
}

function lanePortBase() {
  if (!existsSync(".harness/manifest.json")) return DEFAULT_LANE_PORT_BASE;
  const base = readJson(".harness/manifest.json").lanePortBase;
  return base === undefined ? DEFAULT_LANE_PORT_BASE : base;
}

function laneRegistryPath() {
  return path.join(laneCommonDir(), "harness-lane-ports.json");
}

// { "<feature-id>": <first port> }; a missing file is an empty registry. An unreadable one is
// empty too, but says so: it forgets every reservation (#123).
function readLaneRegistry() {
  const file = laneRegistryPath();
  if (!existsSync(file)) return {};
  try {
    const registry = JSON.parse(readFileSync(file, "utf8"));
    if (registry && typeof registry === "object" && !Array.isArray(registry)) return registry;
  } catch {
    // reported below
  }
  console.log(`[WARN] ${file} is not a valid lane port registry — starting from an empty one; running lanes may need new ports`);
  return {};
}

// Written whole or not at all: a torn write left a registry that read as empty (#123).
function writeLaneRegistry(registry) {
  writeFileAtomic(laneRegistryPath(), `${JSON.stringify(registry, null, 2)}${EOL}`);
}

// Two lane-new runs at once (parallel agents) read the same registry and could take the same
// block, so a read-modify-write of the registry holds a lock file beside it (#123). A lock
// older than a minute is left over from a killed run and is taken over.
function withLaneRegistryLock(action) {
  const lock = `${laneRegistryPath()}.lock`;
  const deadline = Date.now() + 10000;
  let fd;
  for (;;) {
    try {
      fd = openSync(lock, "wx");
      break;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      try {
        if (Date.now() - statSync(lock).mtimeMs > 60000) rmSync(lock, { force: true });
      } catch {
        // released meanwhile
      }
      if (Date.now() > deadline) fail(`lane port registry is locked by another lane command (${lock}); retry, or delete the lock if no lane command is running`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  try {
    return action();
  } finally {
    closeSync(fd);
    rmSync(lock, { force: true });
  }
}

// Reserves (or returns the held) port block for a lane, first releasing blocks whose lane
// branch no longer exists. A block never overlaps another lane's.
function reserveLanePorts(featureId) {
  return withLaneRegistryLock(() => reserveLanePortsLocked(featureId));
}

function reserveLanePortsLocked(featureId) {
  const registry = readLaneRegistry();
  for (const id of Object.keys(registry)) {
    if (id !== featureId && !branchExists(laneBranchName(id))) delete registry[id];
  }
  if (!Number.isInteger(registry[featureId])) {
    const held = Object.entries(registry).filter(([id]) => id !== featureId).map(([, port]) => port);
    let candidate = lanePortBase();
    while (held.some((port) => Math.abs(port - candidate) < LANE_PORT_BLOCK)) candidate += LANE_PORT_BLOCK;
    if (candidate + LANE_PORT_BLOCK - 1 > 65535) fail("no free lane port block left below 65535 — drop or land a lane first");
    registry[featureId] = candidate;
  }
  writeLaneRegistry(registry);
  return registry[featureId];
}

function releaseLanePorts(featureId) {
  withLaneRegistryLock(() => {
    const registry = readLaneRegistry();
    if (!(featureId in registry)) return;
    const port = registry[featureId];
    delete registry[featureId];
    writeLaneRegistry(registry);
    console.log(`Released lane ports ${port}-${port + LANE_PORT_BLOCK - 1}`);
  });
}

// Ignores .env.lane in every worktree through the shared info/exclude file, so the project's
// own .gitignore is never edited.
function excludeLaneEnvFile() {
  const excludePath = path.join(laneCommonDir(), "info", "exclude");
  const current = existsSync(excludePath) ? readFileSync(excludePath, "utf8") : "";
  if (current.split(/\r?\n/).includes(LANE_ENV_FILE)) return;
  mkdirSync(path.dirname(excludePath), { recursive: true });
  const prefix = current && !current.endsWith("\n") ? "\n" : "";
  writeFileSync(excludePath, `${current}${prefix}# Harness lane environment (feat-057)${EOL}${LANE_ENV_FILE}${EOL}`, "utf8");
}

function writeLaneEnvironment(featureId, worktreeDir, port) {
  const lines = [
    "# Written by lane-new (feat-057): this lane's own ports and database suffix.",
    `HARNESS_LANE=${featureId}`,
    `HARNESS_PORT_BASE=${port}`,
    `HARNESS_DB_SUFFIX=_${featureId.replace(/-/g, "_")}`,
  ];
  writeFileSync(path.join(worktreeDir, LANE_ENV_FILE), `${lines.join(EOL)}${EOL}`, "utf8");
  excludeLaneEnvFile();
}

// Copies the main checkout's .env into a new lane only when git ignores it there, so secrets
// never become an untracked file in the lane that a commit could pick up.
function copyMainEnvToLane(mainRoot, worktreeDir) {
  const source = path.join(mainRoot, ".env");
  if (!existsSync(source)) return;
  const destination = path.join(worktreeDir, ".env");
  if (existsSync(destination)) return;
  const ignored = spawnSync("git", ["check-ignore", "-q", ".env"], { cwd: mainRoot }).status === 0;
  const tracked = spawnSync("git", ["ls-files", "--error-unmatch", ".env"], { cwd: mainRoot, stdio: "ignore" }).status === 0;
  if (!ignored || tracked) {
    console.log("NOTE: .env was not copied into the lane — git does not ignore it here, so a lane commit could pick up its secrets. Add .env to .gitignore to have lanes copy it.");
    return;
  }
  writeFileSync(destination, readFileSync(source));
  console.log("Copied .env from the main checkout into the lane (yours to change there).");
}

function laneNew(featureId) {
  if (!featureId) {
    fail("usage: node scripts/framework-check.mjs lane-new <feature-id>");
  }
  const branch = laneBranchName(featureId);
  const existingWorktree = findWorktreeForBranch(branch);
  if (existingWorktree) {
    console.log(`Lane already exists: ${branch} at ${existingWorktree}`);
    return;
  }

  const { features } = loadFeaturesWithState();
  const feature = features.find((item) => item.id === featureId);
  if (!feature) {
    fail(`feature ${featureId} not found in feature_list.json`);
  }
  const currentState = feature.state;
  if (currentState === "passing") {
    fail(`feature ${featureId} is already passing — nothing to do`);
  }
  if (currentState === "blocked") {
    fail(`feature ${featureId} is blocked — unblock it before starting a lane`);
  }
  const unmet = getFeatureDependencies(feature).filter((dependencyId) => {
    const dependency = features.find((item) => item.id === dependencyId);
    return !dependency || dependency.state !== "passing";
  });
  if (unmet.length > 0) {
    fail(`feature ${featureId} has unmet dependencies: ${unmet.join(", ")} — complete those first`);
  }

  // The lane is checked out from HEAD, so its committed shards are the lane's starting state:
  // another feature active there would leave the lane with two active features and fail
  // WIP=1 inside it (#108).
  const otherActive = features
    .filter((item) => item.id !== featureId && readFeatureStateAtRef("HEAD", item.id).state === "active")
    .map((item) => item.id);
  if (otherActive.length > 0) {
    fail(`${otherActive.join(", ")} is active in HEAD's committed state — a lane started here would inherit it and break WIP=1. Finish it (or commit it back to planned) before starting a lane for ${featureId}`);
  }

  const worktreeDir = laneWorktreePath(featureId);
  const addArgs = branchExists(branch)
    ? ["worktree", "add", worktreeDir, branch]
    : ["worktree", "add", "-b", branch, worktreeDir];
  console.log(`=== Creating lane: ${branch} ===`);
  const result = spawnSync("git", addArgs, { stdio: "inherit" });
  if ((result.status ?? 1) !== 0) {
    fail(`git worktree add failed for ${branch}`);
  }

  // Always written: the lane starts from HEAD, where the feature may still be planned even when
  // this checkout's uncommitted shard already says active (#108).
  const laneDir = laneHarnessDir(worktreeDir);
  const shardDir = path.join(laneDir, featureStateDir);
  mkdirSync(shardDir, { recursive: true });
  writeFileSync(
    path.join(shardDir, `${featureId}.json`),
    `${JSON.stringify({ state: "active", evidence: feature.evidence }, null, 2)}${EOL}`,
    "utf8",
  );

  const port = reserveLanePorts(featureId);
  writeLaneEnvironment(featureId, laneDir, port);
  copyMainEnvToLane(laneHarnessDir(repoRoot()), laneDir);

  console.log("");
  console.log(`Lane ready: ${laneDir}`);
  console.log(`Branch: ${branch}`);
  console.log(`Ports: ${port}-${port + LANE_PORT_BLOCK - 1} (HARNESS_PORT_BASE in the lane's ${LANE_ENV_FILE})`);
  console.log(`Feature ${featureId} marked active in the lane's ${featureStateDir}/${featureId}.json (uncommitted).`);
  console.log("Next: work the feature inside that worktree, verify, commit, then run lane-land from the branch you want to merge into.");
}

function readFeatureStateAt(worktreePath, featureId) {
  return readFeatureStateFrom(path.join(laneHarnessDir(worktreePath), featureStatePath(featureId)));
}

function readFeatureStateAtRef(branch, featureId) {
  // git object pathspecs are always forward-slash, regardless of host OS —
  // featureStatePath() uses path.join (backslashes on Windows), so build the
  // pathspec directly instead of reusing it here. "./" makes it relative to this
  // directory rather than the repository root, for a harness in a subdirectory (#105).
  const content = gitCapture(["show", `${branch}:./${featureStateDir}/${featureId}.json`]);
  if (!content) {
    return { state: "planned", evidence: "" };
  }
  try {
    const shard = JSON.parse(content);
    return { state: getFeatureState(shard) ?? "planned", evidence: typeof shard.evidence === "string" ? shard.evidence : "" };
  } catch {
    return { state: "planned", evidence: "" };
  }
}

function laneList() {
  const laneRefs = (gitCapture(["for-each-ref", "--format=%(refname:short)", "refs/heads/lane"]) ?? "")
    .split(/\r?\n/)
    .filter(Boolean);
  if (laneRefs.length === 0) {
    console.log("No lanes found (no local lane/* branches).");
    return;
  }
  console.log("=== Lanes ===");
  console.log("");
  const registry = readLaneRegistry();
  for (const branch of laneRefs) {
    const featureId = laneFeatureIdFromBranch(branch);
    const worktreePath = findWorktreeForBranch(branch);
    const { state } = worktreePath
      ? readFeatureStateAt(worktreePath, featureId)
      : readFeatureStateAtRef(branch, featureId);
    const port = registry[featureId];
    const ports = Number.isInteger(port) ? `${port}-${port + LANE_PORT_BLOCK - 1}` : "(none)";
    console.log(`  ${branch}  feature=${featureId}  state=${state}  ports=${ports}  worktree=${worktreePath ?? "(none)"}`);
  }
}

function laneLand(featureId) {
  if (!featureId) {
    fail("usage: node scripts/framework-check.mjs lane-land <feature-id>");
  }
  const branch = laneBranchName(featureId);
  if (!branchExists(branch)) {
    fail(`lane branch ${branch} does not exist`);
  }
  const { state } = readFeatureStateAtRef(branch, featureId);
  if (state !== "passing") {
    fail(`feature ${featureId} is not marked passing on ${branch} — verify and commit it in the lane before landing`);
  }

  const status = gitCapture(["status", "--porcelain"]) ?? "";
  if (status.trim()) {
    fail("current branch has uncommitted changes — commit or stash before landing a lane");
  }

  console.log(`=== Landing lane: ${branch} into ${getCurrentBranch()} ===`);
  const merge = spawnSync("git", ["merge", "--no-ff", branch, "-m", `Merge lane ${branch} (feature ${featureId})`], {
    stdio: "inherit",
  });
  if ((merge.status ?? 1) !== 0) {
    fail(`merge of ${branch} failed — resolve conflicts, then finish the merge manually`);
  }
  // Ports are released only once the worktree is gone: a worktree that stays (removal failed)
  // may still be running on its block (#123).
  const worktreePath = findWorktreeForBranch(branch);
  let removed = true;
  if (worktreePath) {
    const remove = spawnSync("git", ["worktree", "remove", worktreePath], { stdio: "inherit" });
    if ((remove.status ?? 1) !== 0) {
      removed = false;
      console.log(`[WARN] could not remove worktree ${worktreePath} automatically — remove it manually once clean; its ports stay reserved until then (lane-drop or the next lane-new releases them)`);
    }
  }
  if (removed) releaseLanePorts(featureId);
  const deleteBranch = spawnSync("git", ["branch", "-d", branch], { stdio: "inherit" });
  if ((deleteBranch.status ?? 1) !== 0) {
    console.log(`[WARN] could not delete branch ${branch} automatically — delete it manually if no longer needed`);
  }

  console.log("");
  console.log(`Lane landed: ${branch} merged, worktree and branch cleaned up.`);
}

function laneDrop(featureId) {
  if (!featureId) {
    fail("usage: node scripts/framework-check.mjs lane-drop <feature-id>");
  }
  const branch = laneBranchName(featureId);
  const worktreePath = findWorktreeForBranch(branch);
  if (!worktreePath) {
    fail(`no worktree found for lane ${branch}`);
  }
  console.log(`=== Dropping lane: ${branch} ===`);
  const result = spawnSync("git", ["worktree", "remove", worktreePath], { stdio: "inherit" });
  if ((result.status ?? 1) !== 0) {
    fail(
      `could not remove worktree ${worktreePath} — commit, stash, or discard its changes first (git worktree remove --force will discard them, run it yourself if that is what you intend)`,
    );
  }
  releaseLanePorts(featureId);
  console.log("");
  console.log(`Worktree removed. Branch ${branch} still exists — delete it manually (git branch -D ${branch}) if it's no longer needed.`);
}

// Advisory only — never creates a worktree, never writes state, never starts
// anything. It answers "what could run in parallel right now", so an agent
// can propose a plan and a human can approve it before any lane-new runs
// (feat-021, D-017's human-in-the-loop extension). "Independent" here means
// dependency-graph safe only: every candidate already has its dependencies
// passing (the same gate lane-new enforces per-feature), so by construction
// none of them can depend on another still-open candidate in the same set.
// It is not a promise that two candidates leave disjoint files untouched —
// this framework does not track per-feature file scope, so that risk is
// still reviewed by a human at lane-land time, same as any merge.
function laneSuggest() {
  const { features } = loadFeaturesWithState();
  const byId = new Map(features.map((feature) => [feature.id, feature]));

  const claimedByLane = new Set(
    (gitCapture(["for-each-ref", "--format=%(refname:short)", "refs/heads/lane"]) ?? "")
      .split(/\r?\n/)
      .filter(Boolean)
      .map((branch) => laneFeatureIdFromBranch(branch))
      .filter(Boolean),
  );

  const candidates = features.filter((feature) => {
    if (getFeatureState(feature) !== "planned") {
      return false;
    }
    if (claimedByLane.has(feature.id)) {
      return false;
    }
    const unmet = getFeatureDependencies(feature).filter((dependencyId) => byId.get(dependencyId)?.state !== "passing");
    return unmet.length === 0;
  });

  console.log("=== Lane Suggestions ===");
  console.log("");

  if (candidates.length === 0) {
    console.log("No features are currently startable in parallel: every planned feature either has");
    console.log("unmet dependencies, is blocked, or already has a lane claiming it.");
    return;
  }

  if (candidates.length === 1) {
    const only = candidates[0];
    console.log(`Only one feature is startable right now: ${only.id} (${only.name ?? only.title}).`);
    console.log("Nothing to parallelize yet. Start it directly once approved:");
    console.log(`  npm run lane-new -- ${only.id}`);
    return;
  }

  console.log(`${candidates.length} feature(s) are startable right now and independent of each other`);
  console.log("(dependency-graph safe — none is waiting on another feature in this set):");
  console.log("");
  for (const feature of candidates) {
    const deps = getFeatureDependencies(feature);
    const depsText = deps.length > 0 ? `depends on: ${deps.join(", ")} [passing]` : "no dependencies";
    console.log(`  - ${feature.id}: ${feature.name ?? feature.title} (${depsText})`);
  }
  console.log("");
  console.log("This is a suggestion only — nothing has been created. A human must approve before");
  console.log("any lane is started. Suggested commands, once approved:");
  console.log("");
  for (const feature of candidates) {
    console.log(`  npm run lane-new -- ${feature.id}`);
  }
  console.log("");
  console.log("Note: independence here is dependency-graph safety, not a file-conflict guarantee —");
  console.log("this framework does not track per-feature file scope. Review each lane before");
  console.log("running lane-land on it.");
}

function collectModifiedFiles() {
  const files = new Set();
  // Unstaged, staged and untracked: a staged-only change was missing from files_modified (#124).
  for (const cmd of [
    "git -c core.quotePath=false diff --name-only --relative",
    "git -c core.quotePath=false diff --cached --name-only --relative",
    "git -c core.quotePath=false ls-files --others --exclude-standard",
  ]) {
    try {
      const output = execSync(cmd, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      for (const line of output.split(/\r?\n/)) {
        if (line.trim()) files.add(line.trim());
      }
    } catch {
      // not a git repository — leave empty
    }
  }
  return Array.from(files);
}

function collectDecisionsSummary() {
  let count = 0;
  let latest = "";
  if (existsSync("DECISIONS.md")) {
    for (const line of readText("DECISIONS.md").split(/\r?\n/)) {
      // Only real decision records (D-001, D-002, …) count; the template
      // block at the top of the file must not be counted.
      if (/^### D-\d+:/.test(line)) {
        count += 1;
        latest = line.replace(/^### /, "");
      }
    }
  }
  return { count, latest };
}

function collectVerificationSummary(timestamp, activeFeature) {
  if (!existsSync("feature_list.json")) {
    return { timestamp, active_feature: activeFeature, feature_evidence: "", layers: [] };
  }
  const { features } = loadFeaturesWithState();
  const active = features.find((feature) => getFeatureState(feature) === "active") ?? {};
  return {
    timestamp,
    active_feature: activeFeature,
    feature_evidence: active.evidence ?? "",
    layers: (active.layers ?? []).map((layer) => ({ label: layer.label, cmd: layer.cmd })),
  };
}

function sessionTrace(submode) {
  if (submode !== "start" && submode !== "end") {
    fail("usage: node scripts/framework-check.mjs session-trace start|end");
  }

  const tracesDir = ".harness/traces";
  mkdirSync(tracesDir, { recursive: true });
  const now = new Date();
  const iso = now.toISOString();
  const digits = iso.replace(/\D/g, "");
  const stamp = `${digits.slice(0, 8)}-${digits.slice(8, 14)}`;
  const gitBranch = tryGit("branch --show-current");
  const gitCommit = tryGit("rev-parse --short HEAD");
  const activeFeature = getActiveFeatureId();

  if (submode === "start") {
    const record = {
      session_start: iso,
      git_branch: gitBranch,
      git_commit: gitCommit,
      active_feature: activeFeature,
    };
    const file = path.join(tracesDir, `session-start-${stamp}.json`);
    writeFileSync(file, `${JSON.stringify(record, null, 2)}${EOL}`, "utf8");
    console.log(`Session start recorded: ${file}`);
    console.log(`Active feature: ${activeFeature || "none"}`);
    return;
  }

  const endFields = {
    session_end: iso,
    end_git_branch: gitBranch,
    end_git_commit: gitCommit,
    end_active_feature: activeFeature,
    verification_results: collectVerificationSummary(iso, activeFeature),
    files_modified: collectModifiedFiles(),
    decisions_recorded: collectDecisionsSummary(),
  };

  // Zero-padded stamps sort chronologically, so the last name is the newest start.
  const startFiles = readdirSync(tracesDir)
    .filter((name) => name.startsWith("session-start-") && name.endsWith(".json"))
    .sort();
  const latestStart = startFiles.length > 0 ? path.join(tracesDir, startFiles[startFiles.length - 1]) : "";

  if (!latestStart) {
    const file = path.join(tracesDir, `session-${stamp}-end.json`);
    const record = {
      ...endFields,
      git_branch: gitBranch,
      git_commit: gitCommit,
      active_feature: activeFeature,
      note: "No matching session-start trace found",
    };
    writeFileSync(file, `${JSON.stringify(record, null, 2)}${EOL}`, "utf8");
    console.log(`Session end recorded (no start trace): ${file}`);
    return;
  }

  const merged = { ...readJson(latestStart), ...endFields };
  const tmp = `${latestStart}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(merged, null, 2)}${EOL}`, "utf8");
  renameSync(tmp, latestStart);
  console.log(`Session end recorded in: ${latestStart}`);
}

function scanDebugArtifacts(scanPaths, excludeDirs) {
  const patterns = [
    { exts: new Set([".ts", ".js", ".tsx", ".jsx"]), re: /console\.(log|debug|dir)\(|debugger/ },
    { exts: new Set([".py"]), re: /print\(|pdb\.set_trace/ },
    { exts: new Set([".go"]), re: /fmt\.Println\(|log\.Print/ },
  ];
  const hits = [];

  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!excludeDirs.has(entry.name)) walk(full);
        continue;
      }
      const ext = path.extname(entry.name);
      for (const pattern of patterns) {
        if (!pattern.exts.has(ext)) continue;
        try {
          const lines = readText(full).split(/\r?\n/);
          lines.forEach((line, index) => {
            if (pattern.re.test(line)) hits.push(`${full}:${index + 1}: ${line.trim()}`);
          });
        } catch {
          // unreadable file — skip
        }
      }
    }
  };

  for (const scanPath of scanPaths) {
    walk(scanPath);
  }
  return hits;
}

function cleanStateCheck() {
  console.log("=== Clean State Check ===");
  console.log("");
  let passing = true;
  const check = (ok, passMessage, failMessage) => {
    if (ok) {
      console.log(`  [PASS] ${passMessage}`);
    } else {
      console.log(`  [FAIL] ${failMessage}`);
      passing = false;
    }
  };

  console.log("--- Harness Files ---");
  for (const file of ["AGENTS.md", "CLAUDE.md", "codex.md", "GEMINI.md", "feature_list.json", "DECISIONS.md", "session-handoff.md", "Makefile"]) {
    check(existsSync(file), file, `${file} is missing`);
  }
  if (existsSync("PROGRESS.md")) {
    console.log("  [PASS] PROGRESS.md");
  } else if (existsSync("progress.md")) {
    console.log("  [PASS] progress.md (legacy naming)");
  } else if (existsSync("claude-progress.md")) {
    console.log("  [PASS] claude-progress.md");
  } else {
    check(false, "", "PROGRESS.md (or legacy progress.md) or claude-progress.md is missing");
  }
  for (const dir of ["docs", "templates", "scripts", ".harness", "skills"]) {
    check(existsSync(dir) && statSync(dir).isDirectory(), `${dir}/`, `${dir}/ is missing`);
  }

  console.log("");
  console.log("--- Git Status ---");
  if (isGitRepo()) {
    const status = execSync("git status --porcelain", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    if (status.trim()) {
      console.log("  [FAIL] Uncommitted changes:");
      console.log(execSync("git status --short", { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trimEnd());
      passing = false;
    } else {
      console.log("  [PASS] Working tree clean");
    }
  } else {
    console.log("  [WARN] Not a git repository");
  }

  console.log("");
  console.log("--- Debug Artifacts ---");
  const envScanPaths = (process.env.DEBUG_SCAN_PATHS ?? "").split(/\s+/).filter(Boolean);
  const productRoots = existsSync(".harness/manifest.json")
    ? readJson(".harness/manifest.json").productRoots
    : [];
  const candidates = Array.isArray(productRoots)
    ? [...new Set(productRoots.filter((root) => typeof root === "string").map((root) => {
        if (existsSync(root) && statSync(root).isDirectory()) return root;
        return path.dirname(root);
      }).filter((dir) => dir !== "." && existsSync(dir) && statSync(dir).isDirectory()))]
    : [];
  const scanPaths = envScanPaths.length > 0
    ? envScanPaths
    : candidates.filter((dir) => existsSync(dir) && statSync(dir).isDirectory());
  const finalScanPaths = scanPaths.length > 0 ? scanPaths : ["."];
  const excludeDirs = new Set(
    (process.env.DEBUG_SCAN_EXCLUDE_DIRS ?? ".git node_modules dist build .harness base").split(/\s+/).filter(Boolean),
  );
  const hits = scanDebugArtifacts(finalScanPaths, excludeDirs);
  if (hits.length > 0) {
    console.log("  [WARN] Potential debug statements found (review before committing):");
    for (const hit of hits) {
      console.log(`    ${hit}`);
    }
  } else {
    console.log("  [PASS] No obvious debug artifacts");
  }

  console.log("");
  console.log("--- Feature State ---");
  if (existsSync("feature_list.json")) {
    const { features } = loadFeaturesWithState();
    const activeCount = features.filter((feature) => getFeatureState(feature) === "active").length;
    check(activeCount <= 1, `WIP=${activeCount} (at most 1 active feature)`, `WIP=${activeCount} (multiple active features)`);
  } else {
    console.log("  [WARN] Cannot verify feature state (feature_list.json missing)");
  }

  // A document with the generated block lists its features by itself (feat-082, D-085). Without
  // it, each gate-verified feature (bound evidence, feat-030 onwards) needs a line by hand:
  // agents wrote one in one of five passing eval trials (feat-034, D-045).
  console.log("");
  console.log("--- Quality Document ---");
  const quality = qualityDocument();
  const verified = existsSync("feature_list.json")
    ? loadFeaturesWithState().features
        .filter((feature) => getFeatureState(feature) === "passing" && parseEvidence(feature)?.bound === true)
        .map((feature) => feature.id)
    : [];
  if (quality) {
    check(quality.isCurrent, QUALITY_CURRENT, QUALITY_STALE);
  } else if (verified.length === 0) {
    console.log("  [PASS] No gate-verified features to rate yet");
  } else if (!existsSync(QUALITY_FILE)) {
    console.log(`  [WARN] ${QUALITY_FILE} is missing — cannot check the ratings for ${verified.join(", ")}`);
  } else {
    const text = readText(QUALITY_FILE);
    const unmentioned = verified.filter((id) => !new RegExp(`\\b${id}\\b`).test(text));
    check(
      unmentioned.length === 0,
      `${QUALITY_FILE} mentions every gate-verified feature (${verified.length})`,
      `${QUALITY_FILE} does not mention ${unmentioned.join(", ")}. Add a line for each (for example under Notes: what changed and which modules), rate those modules in the Modules table, and commit.`,
    );
  }

  // A feature passing the gate is a significant change: README.md must describe the app as it
  // is now (feat-051, D-060). It has to change in the latest verified feature's commit or later
  // (or in the working tree), unless that feature declares "readme": "<reason>".
  console.log("");
  console.log("--- README ---");
  const readme = readmeFreshness(verified);
  if (readme.level === "warn") console.log(`  [WARN] ${readme.message}`);
  else check(readme.level === "pass", readme.message, readme.message);
  checkNewCommands(existsSync("progress") ? progressSessions() : [], check);

  // Lint accepts a blank "Mistakes caught" so a fresh skeleton passes (feat-036); the end of
  // the session is where it must be filled in (feat-042, D-053).
  const latest = existsSync("progress") ? progressSessions().at(-1) : undefined;
  const latestMistakes = latest ? mistakesCaughtEntries(readText(path.join("progress", latest.filename))) : null;
  if (latestMistakes !== null) {
    console.log("");
    console.log("--- Mistakes Caught ---");
    check(
      latestMistakes.length > 0,
      `progress/${latest.filename} records the mistakes caught this session`,
      `progress/${latest.filename} leaves "- Mistakes caught:" blank. Write "none", or one entry per mistake ending in → ${MISTAKE_FORMS}.`,
    );
  }
  if (singleNoteMode()) checkSingleNote(existsSync("progress") ? progressSessions() : [], check);
  // A warning only: the log is local, and a note may be right to leave out a skill opened by
  // mistake (feat-060).
  if (latest && skillsUsedIn(readText(path.join("progress", latest.filename))) !== null && readSkillLog().length > 0) {
    console.log("");
    console.log("--- Skills Used ---");
    warnUnlistedSkills(latest);
  }

  console.log("");
  console.log("--- OS Artifacts ---");
  let staged = "";
  try {
    staged = execSync("git diff --cached --name-only", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    // not a git repository — nothing staged
  }
  const osArtifacts = staged.split(/\r?\n/).filter((line) => /\.DS_Store$|Thumbs\.db$/.test(line));
  check(
    osArtifacts.length === 0,
    "No OS artifacts staged",
    `OS artifacts staged: ${osArtifacts.join(", ")}`,
  );

  console.log("");
  if (passing) {
    console.log("=== Clean state check: ALL PASS ===");
    console.log("Ready to commit.");
  } else {
    console.log("=== Clean state check: FAILURES DETECTED ===");
    console.log("Fix issues above before committing.");
    process.exit(1);
  }
}

function runSetup() {
  console.log("=== Installing dependencies ===");
  const command = getInstallCommand();
  if (!command) {
    console.log("  [INFO] No dependency manifest found — skipping");
  } else {
    execSync(command, { stdio: "inherit", shell: true });
  }
  console.log("  [PASS] Setup complete");
}

function runVerifyAll() {
  const script = ["scripts/verify-all", "scripts/verify-all.mjs", "scripts/verify-all.cjs"].find(existsSync);
  if (!script) {
    console.log("[SKIP] Multi-repo component not activated (verify-all script absent)");
    console.log("  Activate it with: node scripts/create-harness.mjs <dir> --with multi-repo");
    return;
  }
  try {
    const result = spawnSync(process.execPath, [script], { stdio: "inherit" });
    const status = result.error ? 1 : (result.status ?? 1);
    if (status === MULTI_REPO_VERIFY_ALL_SKIP) {
      console.log("[SKIP] verify-all ran but nothing was verified yet");
      return;
    }
    if (status !== 0) {
      console.log(`[FAIL] verify-all failed (exit ${status})`);
      process.exit(1);
    }
  } catch (err) {
    console.log(`[FAIL] verify-all failed (${err.message})`);
    process.exit(1);
  }
}

// ./init.sh's chain: the project's own checks, then the harness's environment smoke test. Once
// per session is enough to catch a Node version or platform that breaks the harness (feat-029,
// D-040). Each step prints one line and the notes that say what it did not verify; its full
// output goes to a local log, so a session starts from a page of text, not from every passing
// test (feat-076, D-081).
const FAILURE_TAIL_LINES = 40;

function runVerifyChain() {
  const chain = getVerifyChain();
  if (chain.length === 0) {
    console.log("=== No application runtime detected (harness-only bootstrap) ===");
    console.log("This is expected during initial harness setup.");
  }
  chain.push({ label: "harness environment smoke test", cmd: process.execPath, args: [process.argv[1], "selftest"] });
  // Logs of an earlier start would read as results of steps this one never reached.
  rmSync(".harness/logs/init", { recursive: true, force: true, maxRetries: 3 });
  const logDir = verificationLogDir("init");
  for (const [index, step] of chain.entries()) {
    const display = step.label ?? (step.args ? `${step.cmd} ${step.args.join(" ")}` : step.cmd);
    const log = `${logDir}/${String(index + 1).padStart(2, "0")}-${slugify(display)}.log`;
    // Written before the step runs, so a slow step shows what it is waiting for.
    process.stdout.write(`${display} … `);
    const started = Date.now();
    const fd = openSync(log, "w");
    // With args, run without a shell so argument characters (|, quotes, $) are never
    // reinterpreted — cmd.exe treats single quotes as literal and `|` as a
    // pipe, which broke python's compileall regex on Windows.
    const options = { stdio: ["inherit", fd, fd] };
    const result = step.args ? spawnSync(step.cmd, step.args, options) : spawnSync(step.cmd, { ...options, shell: true });
    closeSync(fd);
    const code = result.error ? 1 : (result.status ?? 1);
    const output = `${readText(log)}${result.error ? `${step.cmd}: ${result.error.message}` : ""}`;
    const lines = output.trimEnd().split(/\r?\n/);
    // An exit code the step marks as "nothing to verify" (pytest's 5: no tests collected)
    // is reported as SKIP rather than passing silently (#97).
    const skipReason = step.skipExitCodes?.[code];
    const failed = !skipReason && !(step.allowedExitCodes ?? [0]).includes(code);
    const verdict = failed ? "FAIL" : skipReason || isVacuousSkip(lines) ? "SKIP" : "PASS";
    console.log(`[${verdict}] (${formatDuration(Date.now() - started)}) — full output: ${log}`);
    if (skipReason) console.log(`  [SKIP] ${skipReason} — not verified`);
    for (const line of lines.filter((text) => /\[(SKIP|WARN)\]/.test(text))) console.log(`  ${line.trim()}`);
    if (failed) {
      console.log(`  Last ${FAILURE_TAIL_LINES} lines of output:`);
      for (const line of lines.slice(-FAILURE_TAIL_LINES)) console.log(`  | ${line}`);
      process.exit(1);
    }
  }
}

function printHelp() {
  console.log("Commands, each a make target and an npm script (make <target>, npm run <target>):");
  console.log("");
  console.log("  setup          Install all dependencies from scratch");
  console.log("  dev            Start local development server");
  console.log("  check [FULL=1]   Run check-full, or only lint when the change touches only documentation (other layers SKIP)");
  console.log("  check-full       Every layer in order: lint, check-arch, typecheck, test, build, e2e, verify-all, quality");
  console.log("  lint           Layer 1: static analysis");
  console.log("  typecheck      Layer 1b: type checking");
  console.log("  test           Layer 2: runtime tests");
  console.log("  build          Layer 3: build verification");
  console.log("  e2e            Layer 3b: end-to-end tests (here: the adoption matrix, when the change touches adoption)");
  console.log("  quality        Opt-in metric gates from .harness/quality.json (coverage, mutation, …)");
  console.log("  check-arch     Architecture constraint enforcement");
  console.log("  verify-feature F=<id> [SKIP_REVIEW=1]  Run all verification layers for a feature (commit its code first; needs .harness/reviews/<id>.md)");
  console.log("  review F=<id>          Print the brief a reviewer who did not write the change needs, and where the review goes");
  console.log("  shape IDEA=\"<idea>\"     Before a feature is declared: related features, decisions and files, and the questions to ask");
  console.log("  clarify F=<id> [RECORD=<file>]  Print a feature's clarify checklist and flags, or record the answers");
  console.log("  activate F=<id> [SKIP_CLARIFY=1]  Activate a feature when dependencies allow and its clarifications are recorded");
  console.log("  evidence-check [BASE=<ref>]  Fail if a feature passing on this branch changed code after its evidence commit");
  console.log("  lane-new F=<id>   Create a sibling git worktree lane on branch lane/<id>");
  console.log("  lane-list         List local lane/* branches, their feature, state, worktree");
  console.log("  lane-land F=<id>  Merge a passing lane back and clean up its worktree/branch");
  console.log("  lane-drop F=<id>  Abandon a lane's worktree without merging");
  console.log("  lane-suggest      List features startable in parallel right now (advisory, creates nothing)");
  console.log("  migrate-feature-state  Move inline state/evidence into .harness/state/<id>.json");
  console.log("  add-feature ID=<id> NAME=<name>  Append a declaration-only feature stub");
  console.log("  vcr            check (architecture rules included) + record trail");
  console.log("  session-start  Record session start");
  console.log("  session-end    Record session end");
  console.log("  pr               Push this branch and open its pull request; with merge auto in .harness/autonomy.json, enable auto-merge");
  console.log("  next             The next unblocked planned feature and the prompt that starts its session (or: the plan is done)");
  console.log("  run-plan MAX=<n> [BUDGET=<usd>]  For a person: run up to n headless Claude Code sessions, one per feature, with next's prompt (spends tokens)");
  console.log("  context-cost     About how many tokens an agent reads to start a session, part by part; lint caps it at startupTokenBudget");
  console.log("  skill [NAME=<name>]  Print a skill's SKILL.md and record the load (no name lists the skills)");
  console.log("  skills-sync      Write .claude/skills/<name>/SKILL.md for every skill, so Claude Code offers it as /name");
  console.log("  clean-check    Pre-commit clean state verification");
  console.log("  hooks-install  Opt in to the harness git hooks (lint + check-arch on commit, commit-message rules, no push to the default branch)");
  console.log("  hooks-uninstall  Remove the harness git hooks (git's default hooks folder again)");
  console.log("  verify-all     Run every repository's verify script (the optional multi-repo component)");
  console.log("  create-harness D=<dir>  Place the harness in a new or existing project; existing files are kept");
  console.log("  harness-upgrade D=<dir>  Refresh an adopted project's framework files, backing them up first");
  console.log("  harness-audit [D=<dir>]  Check a project's manifest, file classification, templates and skills");
  console.log("  backup-list [DIR=<dir>]  List the backups harness-upgrade took");
  console.log("  backup-pin F=<backup-id> [DIR=<dir>]  Keep a backup when old ones are pruned");
  console.log("  backup-unpin F=<backup-id> [DIR=<dir>]  Let a pinned backup be pruned again");
  console.log("  backup-restore F=<backup-id|latest> [DIR=<dir>]  Put back the files an upgrade replaced");
  console.log("  report           Recent sessions, their results and skill usage (last 7 days)");
  console.log("  skill-usage [DAYS=<n>]  How many sessions used each skill, and which went unused (default 30 days)");
  console.log("  sweep            Periodic cleanup: archive old session traces, prune leftovers, report drift from the manifest and how old the module ratings are");
  console.log("  harness-docs     Regenerate docs/HARNESS.md from the Makefile and package.json (npm only)");
  console.log("  help           Show this help");
  console.log("");
  console.log("npm arguments go after --:");
  console.log("  npm run verify-feature -- <id> [--skip-review] [--allow-dirty]    npm run activate -- <id> [--skip-clarify]");
  console.log("  npm run clarify -- <id> [--record <file>]    npm run review -- <id>    npm run lane-new | lane-land | lane-drop -- <id>");
  console.log("  npm run add-feature -- <id> <name> [--behavior <text>] [--verification <text>] [--depends a,b] [--layer label=cmd] [--readme <reason>]");
  console.log("  npm run shape -- \"<idea>\"    npm run skill -- <name>    npm run evidence-check -- --base <ref>");
  console.log("  npm run check -- --full    npm run e2e -- --full    npm run run-plan -- --max <n> [--budget-usd <x>]");
  console.log("  npm run report -- [--days <n>] [--json]    npm run skill-usage -- [--days <n>] [--json]    npm run sweep -- --older-than <days>");
  console.log("  npm run create-harness -- <dir> [--with <component>]    npm run harness-upgrade -- <dir> [--dry-run] [--scripts-only | --apply-scripts]");
  console.log("  npm run harness-audit -- [<dir>]    npm run backup-list -- [<dir>]    npm run backup-pin | backup-unpin | backup-restore -- <backup-id> [<dir>]");
  console.log("Only a person decides --skip-review or --skip-clarify; --allow-dirty records evidence bound to no commit, for a trial run.");
  console.log("");
  console.log("Without a make target or npm script, as node scripts/framework-check.mjs <command>:");
  console.log("  brief            Start-of-session summary: active feature, what can start, stale evidence, last session's risks and next step");
  console.log("  progress-new \"<title>\"  Start this session's note in progress/ (number, date, heading, sections; its facts too with singleNote)");
  console.log("  progress-update  Regenerate the progress state and session index, the verified features where docs/quality-document.md has the marks, and session-handoff.md with singleNote");
  console.log("  ratings-age      How many features passed since the module ratings last changed (npm run sweep prints it)");
  console.log("  progress-migrate  Move a single-file PROGRESS.md into progress/ and generate the dashboard");
  console.log("  selftest [--full]  Environment smoke test (./init.sh runs it); --full runs every harness self-test");
}

switch (mode) {
  case "lint": {
    for (const path of requiredFiles) {
      ensureExists(path);
    }
    ensureProgressArtifact();
    for (const path of requiredDirs) {
      ensureExists(path);
      if (!statSync(path).isDirectory()) {
        fail(`${path} must be a directory`);
      }
    }
    if (existsSync("package.json")) {
      readJson("package.json");
    }
    readJson("feature_list.json");
    readJson(".harness/arch-rules.json");
    ensureQualityConfig();
    // init.sh's first run on a just-adopted project hasn't had a chance to fill in docs yet;
    // warn there, and in arch-003 (arch:no-placeholders below), instead of failing so
    // `./init.sh` still completes (#23, feat-076). A manually-run `npm run check`,
    // `npm run lint` or `npm run check-arch` still fails on an unfilled doc.
    ensureNoPlaceholders({ warnOnly: process.env.CW_INIT_SH === "1" });
    ensureSkills();
    ensureCommandSurfaces();
    ensureReadmeContract();
    ensureMustRulesEnforced();
    ensureProgressLog();
    ensureCiRunsEvidenceCheck();
    ensureCommitRules();
    ensureAgentsLoadSkillsByCommand();
    ensureAgentsNamesSkills();
    ensureAgentsSafeguards();
    ensureAgentsReferences();
    ensureEntryFiles();
    ensureSkillWrappers();
    ensureAutonomyPolicy();
    ensureReviewFiles();
    // Last: the brief it measures reads the progress log and the autonomy policy, whose own
    // checks above report a malformed file better.
    ensureStartupTokenBudget();
    pass("Harness files, JSON manifests, and framework docs are present");
    break;
  }
  case "typecheck": {
    ensureFeatureShape();
    pass("Feature tracker schema is consistent");
    ensureGateEvidence();
    // A warning, not a failure: re-verifying needs a clean tree, and the commit that changes
    // a feature's layers must itself pass check first (feat-030, D-041).
    warnStaleEvidence();
    break;
  }
  case "test": {
    testProject();
    break;
  }
  case "selftest": {
    const unknown = args.filter((arg) => arg !== "--full");
    if (unknown.length > 0) fail(`unknown selftest option ${unknown[0]} (usage: node scripts/framework-check.mjs selftest [--full])`);
    runSelfTests({ full: args.includes("--full") });
    break;
  }
  case "build": {
    ensureMakeTargets();
    ensureShellScripts();
    pass("Command surfaces and shell entrypoints are wired correctly");
    break;
  }
  case "arch:required-surfaces": {
    for (const path of requiredFiles) {
      ensureExists(path);
    }
    ensureProgressArtifact();
    for (const path of requiredDirs) {
      ensureExists(path);
    }
    console.log("PASS");
    break;
  }
  case "arch:wip-contract": {
    ensureFeatureGraph();
    ensureLaneWipContract();
    console.log("PASS");
    break;
  }
  case "arch:no-placeholders": {
    ensureNoPlaceholders({ warnOnly: process.env.CW_INIT_SH === "1" });
    console.log("PASS");
    break;
  }
  case "lint:progress-log": {
    ensureProgressLog();
    break;
  }
  case "progress-update": {
    updateProgress();
    break;
  }
  case "ratings-age": {
    console.log(ratingsAge());
    break;
  }
  case "progress-new": {
    newProgressNote(args.join(" "));
    break;
  }
  case "pr": {
    openPullRequest();
    break;
  }
  case "next": {
    printNext();
    break;
  }
  case "run-plan": {
    runPlan(args);
    break;
  }
  case "lint:autonomy": {
    ensureAutonomyPolicy();
    break;
  }
  case "skill": {
    loadSkill(args[0]);
    break;
  }
  case "lint:agents-skill-command": {
    ensureAgentsLoadSkillsByCommand();
    break;
  }
  case "lint:skills": {
    ensureSkills();
    ensureAgentsNamesSkills();
    break;
  }
  case "lint:agents-safeguards": {
    ensureAgentsSafeguards();
    break;
  }
  case "lint:agents-references": {
    ensureAgentsReferences();
    break;
  }
  case "lint:skill-wrappers": {
    ensureSkillWrappers();
    break;
  }
  case "skills-sync": {
    syncSkillWrappers();
    break;
  }
  case "brief": {
    console.log(sessionBrief());
    break;
  }
  case "context-cost": {
    printContextCost();
    break;
  }
  case "lint:context-cost": {
    ensureStartupTokenBudget();
    break;
  }
  case "progress-migrate": {
    migrateProgressLog();
    break;
  }
  case "lint:command-surfaces": {
    ensureCommandSurfaces();
    break;
  }
  case "lint:must-rules": {
    ensureMustRulesEnforced();
    break;
  }
  case "lint:readme": {
    ensureReadmeContract();
    break;
  }
  case "lint:ci-evidence": {
    ensureCiRunsEvidenceCheck();
    break;
  }
  case "arch:sharded-state": {
    ensureFeatureShape();
    console.log("PASS");
    break;
  }
  case "record-feature-pass": {
    const [featureId, ...evidenceParts] = args;
    if (!featureId || evidenceParts.length === 0) {
      fail("usage: node scripts/framework-check.mjs record-feature-pass <feature-id> <evidence>");
    }
    recordFeaturePass(featureId, evidenceParts.join(" "));
    break;
  }
  case "e2e": {
    reportE2eStatus(args);
    break;
  }
  case "dev": {
    reportDevStatus();
    break;
  }
  case "record-trail": {
    recordTrail(args[0] || "check");
    break;
  }
  case "manifest": {
    ensureManifest();
    break;
  }
  case "run-layer": {
    runLayer(args[0]);
    break;
  }
  case "check-arch": {
    checkArch();
    break;
  }
  case "verify-feature": {
    const unknown = args.filter((arg) => arg.startsWith("--") && arg !== "--allow-dirty" && arg !== "--skip-review");
    if (unknown.length > 0) {
      fail(`unknown verify-feature option ${unknown[0]} (expected --allow-dirty or --skip-review)`);
    }
    verifyFeature(args.find((arg) => !arg.startsWith("--")), { allowDirty: args.includes("--allow-dirty"), skipReview: args.includes("--skip-review") });
    break;
  }
  case "review": {
    reviewBrief(args[0]);
    break;
  }
  case "lint:reviews": {
    ensureReviewFiles();
    break;
  }
  case "session-trace": {
    sessionTrace(args[0]);
    break;
  }
  case "clean-state-check": {
    cleanStateCheck();
    break;
  }
  case "pre-commit": {
    preCommit();
    break;
  }
  case "pre-push": {
    prePush(args[0] ?? "origin");
    break;
  }
  case "commit-msg": {
    commitMsg(args[0]);
    break;
  }
  case "lint:commit-rules": {
    ensureCommitRules();
    break;
  }
  case "hooks-install": {
    hooksInstall();
    break;
  }
  case "hooks-uninstall": {
    hooksUninstall();
    break;
  }
  case "setup": {
    runSetup();
    break;
  }
  case "verify-all": {
    runVerifyAll();
    break;
  }
  case "quality": {
    // This repository's coverage gate runs the full self-tests again, so it waits with them.
    if (isFrameworkRepository() && process.env.CW_INIT_SH === "1") {
      console.log("[SKIP] Quality gates — not run at session start (./init.sh): coverage runs the full self-tests — npm run quality runs them");
      break;
    }
    process.exitCode = runQualityGates();
    break;
  }
  case "lane-new": {
    laneNew(args[0]);
    break;
  }
  case "lane-list": {
    laneList();
    break;
  }
  case "lane-land": {
    laneLand(args[0]);
    break;
  }
  case "lane-drop": {
    laneDrop(args[0]);
    break;
  }
  case "lane-suggest": {
    laneSuggest();
    break;
  }
  case "migrate-feature-state": {
    migrateFeatureState();
    break;
  }
  case "add-feature": {
    addFeature(args[0], args.slice(1));
    break;
  }
  case "activate": {
    activateFeature(args[0], args.slice(1));
    break;
  }
  case "clarify": {
    clarifyFeature(args[0], args.slice(1));
    break;
  }
  case "shape": {
    shapeIdea(args);
    break;
  }
  case "evidence-check": {
    evidenceCheck(args);
    break;
  }
  case "check": {
    scopedCheck(args);
    break;
  }
  case "verify-chain": {
    runVerifyChain();
    break;
  }
  case "help": {
    printHelp();
    break;
  }
  default:
    fail(`unknown mode ${mode ?? "<none>"}`);
}
