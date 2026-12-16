import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (file) => readFileSync(path.join(ROOT, file), "utf8");

test("agent startup instructions include project standards", () => {
  assert.match(read("AGENTS.md"), /Read project docs.*`docs\/STANDARDS\.md`/);

  // The entry files send every agent to that one list instead of repeating it (feat-076).
  for (const file of ["CLAUDE.md", "GEMINI.md", "codex.md"]) {
    assert.match(read(file), /## Startup\s[\s\S]*?Startup Workflow/, file);
    assert.match(read(file), /AGENTS\.md/, file);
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
      /existing files untouched, but a later `harness-upgrade` overwrites those CORE files/,
    );
    assert.match(usage, /templates\/docs\/STANDARDS\.md \| docs\/STANDARDS\.md/);
  }
});
