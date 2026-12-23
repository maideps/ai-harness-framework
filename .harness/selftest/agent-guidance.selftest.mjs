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
  for (const words of ["progress-new", "Record decisions in `DECISIONS.md`", "Update `README.md`", "In `docs/quality-document.md`", "npm run verify-feature"]) {
    assert.ok(stepOf(words) >= 0 && stepOf(words) < update, words);
  }
  assert.ok(stepOf("Run `npm run clean-check`") > update);
});

// ---- feat-082 (D-085): closing a feature asks only for the documentation its change needs ----
// An upgrade never rewrites a project's docs/ nor the templates it may customize, so those are
// read only in the framework's own repository.
const FRAMEWORK = JSON.parse(read(".harness/manifest.json")).frameworkRepository === true;
const guides = (name) => [`templates/docs/${name}`, ...(FRAMEWORK ? [`docs/${name}`] : [])];

test("a caught mistake becomes the nearest test; an architecture rule holds across the repository (feat-082)", () => {
  for (const file of ["AGENTS.md", "skills/review/SKILL.md", "skills/session-handoff/SKILL.md", ...guides("USAGE.md")]) {
    const text = read(file);
    assert.match(text, /nearest test[^\n]*would have caught it/, file);
    assert.match(text, /architecture rule[^\n]*holds across the repository/, file);
    assert.doesNotMatch(text, /becomes a rule, a test/, file);
  }
});

test("ratings and the rubric belong to periodic reviews in every shipped instruction (feat-082)", () => {
  for (const file of ["AGENTS.md", "skills/session-handoff/SKILL.md", ...guides("USAGE.md"), ...guides("OBSERVABILITY.md")]) {
    assert.match(read(file), /periodic review/, file);
  }
  for (const file of guides("OBSERVABILITY.md")) {
    assert.match(read(file), /`npm run sweep` says how many features passed/, file);
    assert.doesNotMatch(read(file), /Score each (?:completed )?sprint|After each sprint|before each feature/i, file);
  }
  // Only where the document has the generated list: without it a project keeps its earlier rule.
  for (const file of ["AGENTS.md", "skills/feature-cycle/SKILL.md", "skills/session-handoff/SKILL.md", "skills/update-docs/SKILL.md", ...guides("USAGE.md")]) {
    assert.match(read(file), /(?:where|with|has|lists)[^\n]*(?:list|itself)[^\n]*(?:rating|module ratings)[^\n]*periodic review/i, file);
  }
  assert.doesNotMatch(read("templates/quality-document.md"), /rate the modules it touched/i);
});

test("the shipped templates carry the marks and agree with AGENTS.md on the sprint contract (feat-082)", () => {
  const quality = read("templates/quality-document.md");
  assert.match(quality, /<!-- BEGIN GENERATED VERIFIED FEATURES -->\r?\n- No feature has passed the gate yet\.\r?\n<!-- END GENERATED VERIFIED FEATURES -->/);
  assert.match(read("AGENTS.md"), /approved declaration and its recorded clarifications are its sprint contract/);
  for (const file of guides("OBSERVABILITY.md")) {
    assert.match(read(file), /approved declaration and its recorded clarifications are its sprint contract/, file);
  }
  if (!FRAMEWORK) return;
  assert.doesNotMatch(read("templates/sprint-contract.md"), /Fill this out before starting a feature/);
  assert.match(read("templates/sprint-contract.md"), /only when/i);
  assert.doesNotMatch(read("templates/sprint-contract.md"), /What I Will Build|How I Will Verify|Depends on/, "the declaration already says it");
  assert.match(read("templates/sprint-contract.md"), /## Risks[\s\S]*## Commit Plan/);
  assert.match(read("templates/evaluator-rubric.md"), /periodic review/);
  assert.doesNotMatch(read("templates/evaluator-rubric.md"), /\| Sprint \| Feature \||\[feat-id\]/, "one row per review, not per feature");
  const checklist = read("templates/clean-state-checklist.md");
  assert.match(checklist, /README\.md.*`"readme"`/);
  assert.match(checklist, /new npm script or Make target/);
  assert.doesNotMatch(checklist, /quality-document\.md` updated for modules touched/);
  assert.match(checklist, /new files have appropriate file headers/, "only the ratings and the rubric stop being asked for");
});

test("a new command is documented before the gate, or in README.md after it (feat-082)", () => {
  // evidence-check refuses any other document that changes after the evidence commit.
  for (const file of ["skills/feature-cycle/SKILL.md", "skills/session-handoff/SKILL.md", ...guides("USAGE.md")]) {
    assert.match(read(file), /after the gate[^\n]*only[^\n]*`README\.md`/i, file);
  }
  for (const file of guides("USAGE.md")) assert.doesNotMatch(read(file), /clean-check` checks each line/, file);
});

test("the guides and skills say when README.md changes and that a new command is always documented (feat-082)", () => {
  for (const file of ["AGENTS.md", "skills/feature-cycle/SKILL.md", "skills/session-handoff/SKILL.md", "skills/update-docs/SKILL.md", ...guides("USAGE.md")]) {
    assert.match(read(file), /new (?:npm script|command)/, file);
  }
  for (const file of ["skills/shape/SKILL.md", "skills/clarify/SKILL.md", ...guides("USAGE.md")]) {
    assert.match(read(file), /--readme|"readme"/, file);
  }
});
