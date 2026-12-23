import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (file) => readFileSync(path.join(ROOT, file), "utf8");

test("startup always reads standards and opens the other project docs on demand (feat-077)", () => {
  const startup = read("AGENTS.md").split("## Startup Workflow")[1].split("\n## ")[0];
  assert.match(startup, /Read `docs\/STANDARDS\.md` at every session start/);
  assert.match(startup, /`docs\/ARCHITECTURE\.md` before changing .*structure.*boundar.*architecture rule/);
  assert.match(startup, /`docs\/PRODUCT\.md` before changing .*user.*sees.*requirement is unclear/);
  assert.match(startup, /`README\.md` after .*passes the gate.*updat/);
  for (const file of ["docs/ARCHITECTURE.md", "docs/PRODUCT.md", "README.md"]) {
    assert.equal(startup.split(file).length, 2, `${file} should appear only in its conditional instruction`);
  }
  assert.doesNotMatch(startup, /Read (?:all (?:four )?)?project docs/i);

  // The entry files send every agent to that one list instead of repeating it (feat-076).
  for (const file of ["CLAUDE.md", "GEMINI.md", "codex.md"]) {
    assert.match(read(file), /## Startup\s[\s\S]*?Startup Workflow/, file);
    assert.match(read(file), /AGENTS\.md/, file);
  }
});

test("both usage guides include standards in the startup estimate (feat-077)", () => {
  for (const file of ["docs/USAGE.md", "templates/docs/USAGE.md"]) {
    const estimate = read(file).split("`npm run context-cost` (`make context-cost`)")[1].split("\n\n")[0];
    assert.match(estimate, /entry file.*`docs\/STANDARDS\.md`.*session brief/, file);
    assert.doesNotMatch(estimate, /leaves out.*STANDARDS\.md/, file);
  }
});

test("the usage guides and write-skill state that a skill description says when to use it (feat-070)", () => {
  for (const file of ["docs/USAGE.md", "templates/docs/USAGE.md"]) {
    assert.match(read(file), /every skill's `description` must contain the word `when`/);
  }
  assert.match(read("skills/write-skill/SKILL.md"), /must contain the word `when`/);
});

test("the usage and tools guides describe Claude Code native skills and npm run skills-sync (feat-071)", () => {
  for (const file of ["docs/USAGE.md", "templates/docs/USAGE.md", "docs/TOOLS.md", "templates/docs/TOOLS.md"]) {
    const text = read(file);
    assert.match(text, /`npm run skills-sync`/, file);
    assert.match(text, /`\.claude\/skills\/<name>\/SKILL\.md`/, file);
    assert.match(text, /`npm run skill -- <name>`/, file);
  }
  // Adding a skill without its wrapper fails lint, so the skill for adding one says to sync.
  assert.match(read("skills/write-skill/SKILL.md"), /Run `npm run skills-sync`/);
});

test("adoption guide puts project-specific agent rules in docs/STANDARDS.md", () => {
  for (const file of ["docs/USAGE.md", "templates/docs/USAGE.md"]) {
    const usage = read(file);

    assert.match(usage, /project's own agent rules in `docs\/STANDARDS\.md`/);
    assert.match(
      usage,
      /A full `harness-upgrade` overwrites those CORE files/,
    );
    assert.match(usage, /--scripts-only --dry-run/);
    assert.match(
      usage,
      /`--apply-scripts` only for a full upgrade.*`AGENTS\.md` and `CLAUDE\.md`/,
    );
    assert.match(usage, /templates\/docs\/STANDARDS\.md \| docs\/STANDARDS\.md/);
  }
});

// feat-081: progress-update copies the decisions, commits and files into the note, so it has to
// come after everything it reads. Its review followed the steps in order and lost a decision.
test("session-handoff skill: progress-update comes after every file it reads and before clean-check", () => {
  const skill = read("skills/session-handoff/SKILL.md");
  const steps = skill.slice(skill.indexOf("## Workflow"), skill.indexOf("## Rules")).split(/\r?\n(?=\d+\. )/).slice(1);
  const stepOf = (words) => steps.findIndex((step) => step.includes(words));
  const update = stepOf("framework-check.mjs progress-update");
  for (const words of ["progress-new", "Record decisions in `DECISIONS.md`", "Update `README.md`", "Update `docs/quality-document.md`", "npm run verify-feature"]) {
    assert.ok(stepOf(words) >= 0 && stepOf(words) < update, words);
  }
  assert.ok(stepOf("Run `npm run clean-check`") > update);
});
