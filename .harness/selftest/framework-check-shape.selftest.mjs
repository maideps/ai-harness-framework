import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fixture, write, run, cleanup, featureListFixture, progressFixture, git, commitAll, prFixture } from "./framework-check-helpers.mjs";

// ---- feat-068: from a vague idea to a feature declaration ---------------------------------

function shapeFixture() {
  const root = featureListFixture([
    { id: "feat-001", name: "Invoice export", behavior: "The export command writes a CSV file of every invoice.", verification: "v", dependencies: [], layers: [] },
    { id: "feat-002", name: "Login page", behavior: "A user signs in with a password.", verification: "v", dependencies: [], layers: [] },
  ]);
  write(root, "DECISIONS.md", "# Decisions\n\n### D-001: Invoices are exported as CSV\n\nSpreadsheets read it.\n\n### D-002: Sessions last a day\n\nShort enough.\n");
  write(root, "src/billing.js", "// adds up an invoice\nfunction total(lines) { return 0; }\n");
  write(root, "src/export/run.js", "// writes the file\n");
  write(root, "src/auth.js", "function signIn() {}\n");
  git(root, "init", "-q", "-b", "master");
  git(root, "config", "user.email", "test@example.com");
  git(root, "config", "user.name", "Test");
  commitAll(root, "base");
  return root;
}

// Every file under root but .git, with its content, to show a command wrote nothing.
function snapshot(root) {
  const files = {};
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== ".git") walk(full);
      } else {
        files[path.relative(root, full)] = readFileSync(full, "utf8");
      }
    }
  };
  walk(root);
  return files;
}

const SHAPE_QUESTION_LINES = [
  /1\. What problem does it solve, and for whom\?/,
  /2\. What does done look like from outside/,
  /3\. What is out of scope\?/,
  /4\. What must not change\?/,
  /5\. How will it be verified/,
  /6\. What does it depend on/,
  /7\. Will a user see the change/,
];

test("shape: lists the features, decisions and files an idea's words appear in, and the fixed questions, writing nothing (feat-068)", () => {
  const root = shapeFixture();
  try {
    const before = snapshot(root);
    const result = run(root, "shape", ["export invoices for the accountant"]);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /^Main words: export, invoices, accountant$/m);
    const section = (title) => result.stdout.split(title)[1]?.split(/\r?\n(?=\S)/)[0] ?? "";
    const features = section("Related features (at most 10):");
    assert.match(features, /- feat-001 Invoice export \(export, invoices\)/);
    assert.doesNotMatch(features, /feat-002/);
    const decisions = section("Related decisions (DECISIONS.md, at most 10):");
    assert.match(decisions, /- D-001: Invoices are exported as CSV \(export, invoices\)/);
    assert.doesNotMatch(decisions, /D-002/);
    const files = section("Related files (tracked, at most 20):");
    assert.match(files, /- src\/billing\.js \(invoices\)/, "matched on its contents");
    assert.match(files, /- src\/export\/run\.js \(export\)/, "matched on its path");
    assert.doesNotMatch(files, /auth\.js|feature_list\.json|DECISIONS\.md/, "unrelated files and the two lists already shown are left out");
    for (const question of SHAPE_QUESTION_LINES) assert.match(result.stdout, question);
    assert.match(result.stdout, /human approves the declaration before it is added/);
    assert.match(result.stdout, /npm run add-feature -- <id> <name> --behavior <text> --verification <text>/);
    assert.match(result.stdout, /npm run clarify -- <id>/);
    assert.deepEqual(snapshot(root), before, "shape changes no file");
    assert.equal(git(root, "status", "--porcelain"), "");
  } finally {
    cleanup(root);
  }
});

test("shape: an idea that matches nothing still prints the questions; no idea is a usage error (feat-068)", () => {
  const root = shapeFixture();
  try {
    const result = run(root, "shape", ["quantum", "teleporter"]);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /^=== Shape: quantum teleporter ===$/m, "unquoted words are one idea");
    assert.match(result.stdout, /Related features \(at most 10\):\r?\n {2}none\r?\nRelated decisions \(DECISIONS\.md, at most 10\):\r?\n {2}none\r?\nRelated files \(tracked, at most 20\):\r?\n {2}none/);
    for (const question of SHAPE_QUESTION_LINES) assert.match(result.stdout, question);
    for (const args of [[], ["  "]]) {
      const empty = run(root, "shape", args);
      assert.equal(empty.exit, 1, empty.output);
      assert.match(empty.stderr, /usage: node scripts\/framework-check\.mjs shape "<idea>"/);
    }
  } finally {
    cleanup(root);
  }
});

test("shape: lists at most 20 files, the rarest matches first, and says how many more matched (feat-068, feat-073)", () => {
  const root = shapeFixture();
  try {
    for (let index = 1; index <= 24; index += 1) write(root, `notes/n${String(index).padStart(2, "0")}.md`, "about the invoice\n");
    write(root, "notes/zz-both.md", "invoice export\n");
    commitAll(root, "notes");
    const result = run(root, "shape", ["invoice export"]);
    assert.equal(result.exit, 0, result.output);
    const files = result.stdout.split("Related files (tracked, at most 20):")[1].split(/\r?\nQuestions/)[0];
    const listed = files.split(/\r?\n/).filter((line) => line.startsWith("  - "));
    assert.equal(listed.length, 20, files);
    assert.match(listed[0], /notes\/zz-both\.md \(invoice, export\)/, "both words score more than either alone");
    assert.match(listed[1], /src\/export\/run\.js \(export\)/, "export is in 2 files and invoice in 26, so the rare word ranks above the common one despite the list's order");
    assert.match(listed[2], /notes\/n01\.md \(invoice\)/, "ties keep the list's order");
    assert.match(files, /… and 7 more/, "27 files match: 25 notes, src/billing.js and src/export/run.js");
  } finally {
    cleanup(root);
  }
});

test("shape: matches a stem of five letters at a word start, snake_case and camelCase included; drops common words; binary files match on their path (feat-068)", () => {
  const root = shapeFixture();
  try {
    write(root, "src/invoice_export.js", "// nothing else\n");
    write(root, "src/exportInvoice.js", "// nothing else\n");
    write(root, "src/state.js", "// the state of a session\n");
    write(root, "src/reexported.js", "// reexported helpers\n");
    write(root, "assets/invoice-logo.png", "\0PNG export\0");
    write(root, "assets/blob.bin", "\0export invoice\0");
    commitAll(root, "more files");
    const result = run(root, "shape", ["Status of exported invoices that should never change"]);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /^Main words: status, exported, invoices, change$/m, "that, should and never are common words");
    const files = result.stdout.split("Related files (tracked, at most 20):")[1].split(/\r?\nQuestions/)[0];
    assert.match(files, /- src\/invoice_export\.js \(exported, invoices\)/);
    assert.match(files, /- src\/exportInvoice\.js \(exported, invoices\)/);
    assert.match(files, /- assets\/invoice-logo\.png \(invoices\)/, "a binary file matches on its path, not its contents");
    assert.doesNotMatch(files, /state\.js/, "status keeps five letters: statu does not match state");
    assert.doesNotMatch(files, /reexported\.js/, "a stem matches only at a word start");
    assert.doesNotMatch(files, /blob\.bin/, "a binary file's contents are not read");
    const none = run(root, "shape", ["it is what we do"]);
    assert.equal(none.exit, 0, none.output);
    assert.match(none.stdout, /^Main words: none$/m);
    assert.match(none.stdout, /Related features \(at most 10\):\r?\n {2}none/);
    for (const question of SHAPE_QUESTION_LINES) assert.match(none.stdout, question);
  } finally {
    cleanup(root);
  }
});

test("shape: outside a git repository it still lists features and decisions, and says why no files (feat-068)", () => {
  // Two features: with one, every feature would contain the word, which scores zero (feat-073).
  const root = featureListFixture([
    { id: "feat-001", name: "Invoice export", behavior: "b", verification: "v", dependencies: [], layers: [] },
    { id: "feat-002", name: "Login page", behavior: "b", verification: "v", dependencies: [], layers: [] },
  ]);
  try {
    const result = run(root, "shape", ["invoice"], { GIT_CEILING_DIRECTORIES: path.dirname(root) });
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /- feat-001 Invoice export \(invoice\)/);
    assert.match(result.stdout, /Related decisions \(DECISIONS\.md, at most 10\):\r?\n {2}none/);
    assert.match(result.stdout, /none — not a git repository, so no tracked files/);
  } finally {
    cleanup(root);
  }
});

// ---- feat-073: shape ranks by rare words and caps every list ------------------------------

// The lines a section of shape's output lists after its title, up to the next title.
function shapeSection(stdout, title) {
  const body = stdout.split(title)[1]?.split(/\r?\n(?=\S)/)[0] ?? "";
  return body.split(/\r?\n/).filter((line) => line.startsWith("  "));
}

test("shape: an item matching one rare word ranks above one matching several common words (feat-073)", () => {
  const root = featureListFixture([
    { id: "feat-001", name: "Agent session start", behavior: "An agent starts a session.", verification: "v", dependencies: [], layers: [] },
    { id: "feat-002", name: "Agent session end", behavior: "An agent ends a session.", verification: "v", dependencies: [], layers: [] },
    { id: "feat-003", name: "Agent session pause", behavior: "An agent pauses a session.", verification: "v", dependencies: [], layers: [] },
    { id: "feat-004", name: "Ledger totals", behavior: "The ledger adds up.", verification: "v", dependencies: [], layers: [] },
    { id: "feat-005", name: "Login page", behavior: "A user signs in.", verification: "v", dependencies: [], layers: [] },
  ]);
  try {
    const result = run(root, "shape", ["agent session ledger"]);
    assert.equal(result.exit, 0, result.output);
    assert.deepEqual(shapeSection(result.stdout, "Related features (at most 10):"), [
      "  - feat-004 Ledger totals (ledger)",
      "  - feat-001 Agent session start (agent, session)",
      "  - feat-002 Agent session end (agent, session)",
      "  - feat-003 Agent session pause (agent, session)",
    ], "ledger is in 1 of 5 features (log 5), agent and session in 3 (2 × log 5/3); ties keep the list's order");
  } finally {
    cleanup(root);
  }
});

test("shape: a word every item of a list contains scores zero and lists nothing; a line still names it (feat-073)", () => {
  const root = featureListFixture([
    { id: "feat-001", name: "Agent start", behavior: "An agent starts.", verification: "v", dependencies: [], layers: [] },
    { id: "feat-002", name: "Agent ledger", behavior: "An agent keeps the ledger.", verification: "v", dependencies: [], layers: [] },
  ]);
  try {
    write(root, "DECISIONS.md", "# Decisions\n\n### D-001: One\n\n**Status:** accepted\n\n### D-002: Two\n\n**Status:** accepted\n");
    const result = run(root, "shape", ["agent status"]);
    assert.equal(result.exit, 0, result.output);
    assert.deepEqual(shapeSection(result.stdout, "Related features (at most 10):"), ["  none"], "agent is in every feature");
    assert.deepEqual(shapeSection(result.stdout, "Related decisions (DECISIONS.md, at most 10):"), ["  none"], "status is in every decision");
    const ledger = run(root, "shape", ["agent ledger"]);
    assert.equal(ledger.exit, 0, ledger.output);
    assert.deepEqual(shapeSection(ledger.stdout, "Related features (at most 10):"), ["  - feat-002 Agent ledger (agent, ledger)"], "the zero-scoring word is still named");
  } finally {
    cleanup(root);
  }
});

test("shape: features and decisions stop at 10, each followed by the count of the rest (feat-073)", () => {
  const features = Array.from({ length: 12 }, (_, index) => ({ id: `feat-${String(index + 1).padStart(3, "0")}`, name: `Invoice step ${index + 1}`, behavior: "b", verification: "v", dependencies: [], layers: [] }));
  const root = featureListFixture([...features, { id: "feat-099", name: "Login page", behavior: "b", verification: "v", dependencies: [], layers: [] }]);
  try {
    const decisions = Array.from({ length: 13 }, (_, index) => `### D-${String(index + 1).padStart(3, "0")}: Invoice rule ${index + 1}\n\nBody.\n`);
    write(root, "DECISIONS.md", `# Decisions\n\n${decisions.join("\n")}\n### D-099: Sessions last a day\n\nBody.\n`);
    const result = run(root, "shape", ["invoice"]);
    assert.equal(result.exit, 0, result.output);
    const featureLines = shapeSection(result.stdout, "Related features (at most 10):");
    assert.equal(featureLines.length, 11, featureLines.join("\n"));
    assert.equal(featureLines[0], "  - feat-001 Invoice step 1 (invoice)");
    assert.equal(featureLines[9], "  - feat-010 Invoice step 10 (invoice)");
    assert.equal(featureLines[10], "  … and 2 more");
    const decisionLines = shapeSection(result.stdout, "Related decisions (DECISIONS.md, at most 10):");
    assert.equal(decisionLines.length, 11, decisionLines.join("\n"));
    assert.equal(decisionLines[9], "  - D-010: Invoice rule 10 (invoice)");
    assert.equal(decisionLines[10], "  … and 3 more");
    const few = run(root, "shape", ["login"]);
    assert.deepEqual(shapeSection(few.stdout, "Related features (at most 10):"), ["  - feat-099 Login page (login)"], "no count line when nothing more matched");
  } finally {
    cleanup(root);
  }
});

test("shape: equal scores from different words tie exactly and keep the list's order (feat-073)", () => {
  // ledger is in 1 of 5 features, agent in 4, invoice and export in 2 each: feat-001 scores
  // log 5 + log 5/4 and feat-002 2 × log 5/2, both log 25/4, though summed floats differ.
  const root = featureListFixture([
    { id: "feat-001", name: "First", behavior: "The ledger agent.", verification: "v", dependencies: [], layers: [] },
    { id: "feat-002", name: "Second", behavior: "The invoice export.", verification: "v", dependencies: [], layers: [] },
    { id: "feat-003", name: "Third", behavior: "The agent invoice.", verification: "v", dependencies: [], layers: [] },
    { id: "feat-004", name: "Fourth", behavior: "The agent export.", verification: "v", dependencies: [], layers: [] },
    { id: "feat-005", name: "Fifth", behavior: "The agent.", verification: "v", dependencies: [], layers: [] },
  ]);
  try {
    const result = run(root, "shape", ["ledger agent invoice export"]);
    assert.equal(result.exit, 0, result.output);
    assert.deepEqual(shapeSection(result.stdout, "Related features (at most 10):"), [
      "  - feat-001 First (ledger, agent)",
      "  - feat-002 Second (invoice, export)",
      "  - feat-003 Third (agent, invoice)",
      "  - feat-004 Fourth (agent, export)",
      "  - feat-005 Fifth (agent)",
    ]);
  } finally {
    cleanup(root);
  }
});

// ---- context-cost and startupTokenBudget (feat-069) ----

// Known sizes: AGENTS.md is four 100-character lines written with CRLF (400 characters counted,
// 100 tokens); GEMINI.md is the largest entry file that names AGENTS.md (22 characters, 6
// tokens); codex.md is larger but never names AGENTS.md, so it is not an entry file here.
function contextCostFixture() {
  const root = progressFixture([{ number: 1, date: "2026-10-01" }, { number: 2, date: "2026-10-02" }], [{ id: "feat-001", name: "One", state: "planned" }]);
  write(root, "AGENTS.md", `# AGENTS.md ${"a".repeat(87)}\r\n`.repeat(4));
  write(root, "CLAUDE.md", "See AGENTS.md\n");
  write(root, "GEMINI.md", "Read AGENTS.md first.\n");
  write(root, "codex.md", `${"z".repeat(300)}\n`);
  write(root, "skills/alpha/SKILL.md", "---\nname: alpha\ndescription: Use alpha for a.\n---\n# alpha\n");
  write(root, "skills/beta/SKILL.md", "---\nname: beta\ndescription: Use beta for b.\n---\n# beta\n");
  return root;
}

const NO_GIT = (root) => ({ GIT_CEILING_DIRECTORIES: path.dirname(root) });

function costParts(stdout) {
  return [...stdout.matchAll(/^ {2}(.+?) +(\d+) chars +(\d+) tokens$/gm)].map(([, label, chars, tokens]) => ({ label, chars: Number(chars), tokens: Number(tokens) }));
}

test("context-cost: prints the six startup parts and a total equal to their sum (feat-069, feat-077)", () => {
  const root = contextCostFixture();
  try {
    write(root, "docs/STANDARDS.md", "Standards\r\n");
    const result = run(root, "context-cost", [], NO_GIT(root));
    assert.equal(result.exit, 0, result.output);
    const parts = costParts(result.stdout);
    assert.deepEqual(parts.map((part) => part.label), [
      "AGENTS.md",
      "entry file (GEMINI.md)",
      "docs/STANDARDS.md",
      "session brief (node scripts/framework-check.mjs brief)",
      "latest session note (progress/002-2026-10-02.md)",
      "skills list (2 skills)",
    ]);
    assert.deepEqual(parts[0], { label: "AGENTS.md", chars: 400, tokens: 100 }, "CRLF counts as LF");
    assert.deepEqual(parts[1], { label: "entry file (GEMINI.md)", chars: 22, tokens: 6 }, "the largest file naming AGENTS.md, rounded up");
    assert.deepEqual(parts[2], { label: "docs/STANDARDS.md", chars: 10, tokens: 3 });
    const brief = run(root, "brief", [], NO_GIT(root));
    assert.equal(parts[3].chars, brief.stdout.replace(/\r?\n$/, "").length, "the brief is measured as the brief mode prints it");
    const note = "### Session 002 — 2026-10-02 — Session 002\n\n- Session notes.\n";
    assert.equal(parts[4].chars, note.length);
    const skills = "  alpha — Use alpha for a.\n  beta — Use beta for b.";
    assert.equal(parts[5].chars, skills.length, "one line per skill, no header");
    for (const part of parts) assert.equal(part.tokens, Math.ceil(part.chars / 4), part.label);
    const total = Number(result.stdout.match(/^Total: (\d+) tokens$/m)[1]);
    assert.equal(total, parts.reduce((sum, part) => sum + part.tokens, 0));
    assert.doesNotMatch(result.stdout, /Budget:/, "no budget, no budget line");
  } finally {
    cleanup(root);
  }
});

test("context-cost: an entry file with AGENTS.md's own text and missing notes and skills count 0 (feat-069)", () => {
  const root = progressFixture([], [{ id: "feat-001", name: "One", state: "planned" }]);
  try {
    write(root, "AGENTS.md", "Read AGENTS.md.\n");
    write(root, "CLAUDE.md", "Read AGENTS.md.\n");
    const parts = costParts(run(root, "context-cost", [], NO_GIT(root)).stdout);
    assert.deepEqual(parts.filter((part) => part.tokens === 0).map((part) => part.label), ["entry file (none)", "docs/STANDARDS.md", "latest session note (none)", "skills list (0 skills)"]);
  } finally {
    cleanup(root);
  }
});

test("lint: project standards alone can push startup over budget (feat-077)", () => {
  const root = contextCostFixture();
  try {
    const total = Number(run(root, "context-cost", [], NO_GIT(root)).stdout.match(/^Total: (\d+) tokens$/m)[1]);
    write(root, ".harness/manifest.json", JSON.stringify({ startupTokenBudget: total }));
    assert.equal(run(root, "lint:context-cost", [], NO_GIT(root)).exit, 0);
    write(root, "docs/STANDARDS.md", "x".repeat(801));
    const result = run(root, "lint:context-cost", [], NO_GIT(root));
    assert.equal(result.exit, 1, result.output);
    assert.match(result.output, /over startupTokenBudget .*largest parts: docs\/STANDARDS\.md 201/);
  } finally {
    cleanup(root);
  }
});

test("lint: startupTokenBudget below the total fails naming the largest part; at or above it passes; none means no check (feat-069)", () => {
  const root = contextCostFixture();
  try {
    const total = Number(run(root, "context-cost", [], NO_GIT(root)).stdout.match(/^Total: (\d+) tokens$/m)[1]);
    let result = run(root, "lint:context-cost", [], NO_GIT(root));
    assert.equal(result.exit, 0, result.output);
    assert.equal(result.output, "", "no manifest: no check");
    write(root, ".harness/manifest.json", JSON.stringify({ harness: "x" }));
    result = run(root, "lint:context-cost", [], NO_GIT(root));
    assert.equal(result.exit, 0, result.output);
    assert.equal(result.output, "", "no budget: no check");

    write(root, ".harness/manifest.json", JSON.stringify({ startupTokenBudget: total - 1 }));
    result = run(root, "lint:context-cost", [], NO_GIT(root));
    assert.equal(result.exit, 1, result.output);
    assert.match(result.output, new RegExp(`about ${total} tokens, over startupTokenBudget ${total - 1}`));
    const parts = costParts(run(root, "context-cost", [], NO_GIT(root)).stdout);
    const largest = [...parts].sort((a, b) => b.tokens - a.tokens).slice(0, 3).map((part) => `${part.label} ${part.tokens}`).join(", ");
    assert.ok(largest.startsWith("AGENTS.md 100, "), largest);
    assert.ok(result.output.includes(`largest parts: ${largest} (npm run context-cost`), "the three largest parts, largest first, and no more");
    assert.match(run(root, "context-cost", [], NO_GIT(root)).stdout, new RegExp(`^Budget: ${total - 1} tokens .* over`, "m"));

    write(root, ".harness/manifest.json", JSON.stringify({ startupTokenBudget: total }));
    result = run(root, "lint:context-cost", [], NO_GIT(root));
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, new RegExp(`PASS: .*about ${total} tokens, within startupTokenBudget ${total}`));

    write(root, ".harness/manifest.json", JSON.stringify({ startupTokenBudget: "9000" }));
    result = run(root, "lint:context-cost", [], NO_GIT(root));
    assert.equal(result.exit, 1);
    assert.match(result.output, /startupTokenBudget must be a positive integer/);
    write(root, ".harness/manifest.json", JSON.stringify({ startupTokenBudget: 0 }));
    result = run(root, "lint:context-cost", [], NO_GIT(root));
    assert.equal(result.exit, 1);
    assert.match(result.output, /startupTokenBudget must be a positive integer/);
  } finally {
    cleanup(root);
  }
});

test("context-cost and its lint check never ask gh: the brief is measured without the open-pull-request line (feat-069)", () => {
  const repo = prFixture();
  try {
    assert.equal(run(repo.root, "pr", [], repo.env).exit, 0);
    const brief = run(repo.root, "brief", [], repo.env).stdout;
    assert.match(brief, /^Pull request already open for feat\/x/m, "the fixture's branch has an open pull request");
    const calls = repo.calls().length;
    const cost = run(repo.root, "context-cost", [], repo.env);
    assert.equal(cost.exit, 0, cost.output);
    const briefPart = costParts(cost.stdout).find((part) => part.label.startsWith("session brief"));
    const withoutPr = brief.replace(/\r?\n$/, "").split(/\r?\n/).filter((line) => !line.startsWith("Pull request already open")).join("\n");
    assert.equal(briefPart.chars, withoutPr.length);
    write(repo.root, ".harness/manifest.json", JSON.stringify({ startupTokenBudget: 1 }));
    assert.equal(run(repo.root, "lint:context-cost", [], repo.env).exit, 1);
    assert.equal(repo.calls().length, calls, "neither context-cost nor lint called gh");
  } finally {
    repo.done();
  }
});
