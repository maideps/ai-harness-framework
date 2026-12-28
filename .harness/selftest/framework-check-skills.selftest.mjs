import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { RUNNER, fixture, write, run, cleanup, baseManifest, manifestFixture, progressFixture, todayLocal, git, commitAll } from "./framework-check-helpers.mjs";

test("ensureManifest: fails when a shipped skill named in shippedSkills has no SKILL.md (feat-026)", () => {
  const manifest = baseManifest({ core: [...baseManifest().core, "skills/"], shippedSkills: ["verification", "gone"] });
  const root = manifestFixture(manifest, {
    extraTrackedFiles: { "skills/verification/SKILL.md": "---\nname: verification\ndescription: x\n---\n## When to Use\n" },
  });
  try {
    const result = run(root, "manifest");
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /manifest shipped skill is missing: skills\/gone\/SKILL\.md/);
  } finally {
    cleanup(root);
  }
});

// ---- feat-045: agents look at captures (shipped skills) ---------------------

test("shipped skills tell agents to look at captures before committing and at the gate, screenshots not video (feat-045)", () => {
  const skill = (name) => readFileSync(path.resolve(path.dirname(RUNNER), "..", "skills", name, "SKILL.md"), "utf8");
  const verification = skill("verification");
  assert.match(verification, /During development, before committing/);
  assert.match(verification, /At the gate/);
  assert.match(verification, /you can read images but not watch video/);
  assert.match(skill("review"), /If a layer declares `captures`, open each copy/);
  assert.match(skill("testing"), /"captures": \["test-results\/\*\*\/\*\.png"\]/);
  for (const name of ["verification", "review", "testing"]) {
    assert.match(skill(name), /video/i, `${name} says what video is for`);
  }
});

// ---- feat-059 (D-069): skill usage report ---------------------------------------

// Session notes with the given "Skills used" values (null leaves the line out), skills/alpha
// and skills/beta, and a regenerated dashboard.
function skillsUsedFixture(values) {
  const root = progressFixture([], []);
  for (const name of ["alpha", "beta"]) write(root, `skills/${name}/SKILL.md`, `---\nname: ${name}\n---\n`);
  values.forEach((value, index) => {
    const number = String(index + 1).padStart(3, "0");
    const line = value === null ? "" : `- Skills used:${value}\n`;
    write(root, `progress/${number}-2026-10-01.md`, `### Session ${number} — 2026-10-01 — S\n\n- Goal: g\n${line}- Next best step: n\n`);
  });
  const update = run(root, "progress-update");
  assert.equal(update.exit, 0, update.output);
  return root;
}

test("progress-new: the skeleton has a Skills used section (none with no recorded loads, feat-060), and lint passes (feat-059)", () => {
  const root = progressFixture([], []);
  try {
    assert.equal(run(root, "progress-new", ["Skills"]).exit, 0);
    const note = readFileSync(path.join(root, "progress", `001-${todayLocal()}.md`), "utf8");
    assert.match(note, /^- Mistakes caught: \n- Skills used: none\n- Known risk/m);
    const lint = run(root, "lint:progress-log");
    assert.equal(lint.exit, 0, lint.output);
  } finally {
    cleanup(root);
  }
});

test("lint: Skills used accepts skill folder names and none; rejects an unknown name; skips older notes (feat-059)", () => {
  let root = skillsUsedFixture([null, " alpha, `beta`", " none", " "]);
  try {
    const lint = run(root, "lint:progress-log");
    assert.equal(lint.exit, 0, lint.output);
    assert.match(lint.output, /Session notes name only existing skills under Skills used \(3 notes\)/);
  } finally {
    cleanup(root);
  }
  root = skillsUsedFixture([" alpha, gamma"]);
  try {
    const lint = run(root, "lint:progress-log");
    assert.equal(lint.exit, 1, lint.output);
    assert.match(lint.output, /progress\/001-2026-10-01\.md: Skills used names gamma, which is not a skill folder under skills\//);
  } finally {
    cleanup(root);
  }
});

// ---- feat-060 (D-070): skills load through a harness command that records each use ----

// A git repository with skills alpha and beta, feat-001 active, a dashboard, on branch work.
function skillCommandFixture() {
  const root = progressFixture([], [{ id: "feat-001", name: "One", state: "active" }]);
  for (const name of ["alpha", "beta"]) {
    write(root, `skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: Use ${name} when the task says ${name}.\n---\n# ${name}\n\nBody with a trailing space \n`);
  }
  git(root, "init", "-q", "-b", "work");
  git(root, "config", "user.email", "test@example.com");
  git(root, "config", "user.name", "Test");
  commitAll(root, "base");
  return root;
}

function skillLogOf(root) {
  const file = path.join(root, ".harness", "logs", "skill-usage.jsonl");
  return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
}

test("skill: prints SKILL.md byte for byte and records skill, branch and active feature in an ignored log (feat-060)", () => {
  const root = skillCommandFixture();
  try {
    const result = run(root, "skill", ["alpha"]);
    assert.equal(result.exit, 0, result.output);
    assert.equal(result.stdout, readFileSync(path.join(root, "skills", "alpha", "SKILL.md"), "utf8"));
    const [entry] = skillLogOf(root);
    assert.equal(entry.skill, "alpha");
    assert.equal(entry.branch, "work");
    assert.equal(entry.feature, "feat-001");
    assert.ok(!Number.isNaN(Date.parse(entry.at)));
    assert.equal(git(root, "status", "--porcelain"), "", "the log is ignored by git");
  } finally {
    cleanup(root);
  }
});

test("skill: no name lists skills with descriptions; an unknown name fails listing them (feat-060)", () => {
  const root = skillCommandFixture();
  try {
    let result = run(root, "skill");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /alpha — Use alpha when the task says alpha\./);
    assert.match(result.output, /beta — Use beta when the task says beta\./);
    result = run(root, "skill", ["gamma"]);
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /no skill named gamma\. Available skills:/);
    assert.match(result.stderr, /alpha — /);
    assert.deepEqual(skillLogOf(root), [], "neither a listing nor a failure is recorded");
  } finally {
    cleanup(root);
  }
});

test("progress-new: Skills used comes from the loads since the previous note, or none (feat-060)", () => {
  const root = skillCommandFixture();
  try {
    run(root, "skill", ["beta"]);
    run(root, "skill", ["alpha"]);
    run(root, "skill", ["beta"]);
    assert.equal(run(root, "progress-new", ["First"]).exit, 0);
    const date = todayLocal();
    assert.match(readFileSync(path.join(root, "progress", `001-${date}.md`), "utf8"), /^- Skills used: beta, alpha$/m);

    assert.equal(run(root, "progress-new", ["Second"]).exit, 0);
    assert.match(readFileSync(path.join(root, "progress", `002-${date}.md`), "utf8"), /^- Skills used: none$/m, "no loads since the previous note");
    const boundaries = skillLogOf(root).filter((entry) => entry.note);
    assert.deepEqual(boundaries.map((entry) => entry.note), [`progress/001-${date}.md`, `progress/002-${date}.md`]);
  } finally {
    cleanup(root);
  }
});

test("clean-check: warns, without failing, when the latest note leaves out a skill loaded in its session (feat-060)", () => {
  const root = skillCommandFixture();
  try {
    run(root, "skill", ["alpha"]);
    assert.equal(run(root, "progress-new", ["One"]).exit, 0);
    run(root, "skill", ["beta"]); // loaded after the note was created, same session
    let result = run(root, "clean-state-check");
    assert.match(result.output, /\[WARN\] progress\/001-\d{4}-\d{2}-\d{2}\.md Skills used leaves out skills loaded this session: beta/);
    assert.doesNotMatch(result.output, /leaves out skills loaded this session: .*alpha/);

    const note = path.join(root, "progress", `001-${todayLocal()}.md`);
    write(root, path.relative(root, note), readFileSync(note, "utf8").replace("- Skills used: alpha", "- Skills used: alpha, beta"));
    result = run(root, "clean-state-check");
    assert.doesNotMatch(result.output, /leaves out skills loaded this session/);
  } finally {
    cleanup(root);
  }
});

test("lint: AGENTS.md must tell agents to load skills with npm run skill (feat-060)", () => {
  const root = fixture();
  try {
    write(root, "skills/alpha/SKILL.md", "---\nname: alpha\ndescription: d\n---\n");
    write(root, "AGENTS.md", "# Agents\n\nRead skills/alpha/SKILL.md.\n");
    let result = run(root, "lint:agents-skill-command");
    assert.equal(result.exit, 1);
    assert.match(result.output, /AGENTS\.md must tell agents to load skills with npm run skill/);
    // The whole command: npm run skills-sync does not load a skill.
    write(root, "AGENTS.md", "# Agents\n\nRun `npm run skills-sync`.\n");
    assert.equal(run(root, "lint:agents-skill-command").exit, 1);
    write(root, "AGENTS.md", "# Agents\n\nLoad a skill with `npm run skill -- <name>`.\n");
    result = run(root, "lint:agents-skill-command");
    assert.equal(result.exit, 0, result.output);
  } finally {
    cleanup(root);
  }
});

// ---- feat-070 (D-077): skill descriptions say when to use each skill ------------

test("lint: a skill checked out with CRLF has its frontmatter read", () => {
  const root = fixture();
  try {
    write(root, "skills/alpha/SKILL.md", "---\nname: alpha\ndescription: Use when testing.\n---\n# Alpha\n\n## When to Use\n\n- Always\n".replace(/\n/g, "\r\n"));
    const result = run(root, "lint:skills");
    assert.equal(result.exit, 0, result.output);
  } finally {
    cleanup(root);
  }
});

test("lint: a skill description must contain the word when; one that has it passes (feat-070)", () => {
  const root = fixture();
  try {
    const skill = (description) => `---\nname: alpha\ndescription: ${description}\n---\n# Alpha\n\n## When to Use\n\n- Always\n`;
    write(root, "skills/alpha/SKILL.md", skill("Bootstrapping the harness in a new project."));
    let result = run(root, "lint:skills");
    assert.equal(result.exit, 1);
    assert.match(result.output, /skill alpha description must say when to use the skill/);
    // A whole word: "whenever" alone does not say when.
    write(root, "skills/alpha/SKILL.md", skill("Whenever you like."));
    result = run(root, "lint:skills");
    assert.equal(result.exit, 1);
    write(root, "skills/alpha/SKILL.md", skill("Use when setting up the harness in a new project."));
    result = run(root, "lint:skills");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /Skills validated \(1 skills\)/);
  } finally {
    cleanup(root);
  }
});

test("lint: AGENTS.md must name each shipped skill in its skills list; project skills may be left out (feat-080)", () => {
  const root = fixture();
  try {
    const body = "\n---\n# S\n\n## When to Use\n\n- x\n";
    write(root, "skills/alpha/SKILL.md", `---\nname: alpha\ndescription: Use when alpha is needed.${body}`);
    write(root, "skills/beta/SKILL.md", `---\nname: beta\ndescription: Use when beta is needed.${body}`);
    write(root, "skills/local/SKILL.md", `---\nname: local\ndescription: Use when the project says so.${body}`);
    write(root, ".harness/manifest.json", JSON.stringify({ shippedSkills: ["alpha", "beta"] }));
    const good = "- Before a feature: `alpha`, `beta`";
    write(root, "AGENTS.md", "# Agents\n\n## Skills\n\n- Before a feature: `alpha`\n");
    let result = run(root, "lint:skills");
    assert.equal(result.exit, 1);
    assert.match(result.output, /AGENTS\.md skills list must name the beta skill/);
    assert.doesNotMatch(result.output, /name the (alpha|local) skill/);
    // Only the list under ## Skills counts: the right line elsewhere does not hide a missing one.
    write(root, "AGENTS.md", `# Agents\n\n${good}\n\n## Skills\n\nNone yet.\n`);
    result = run(root, "lint:skills");
    assert.equal(result.exit, 1);
    assert.match(result.output, /must name the alpha skill[\s\S]*must name the beta skill/);
    // A name for a skill that does not exist.
    write(root, "AGENTS.md", `# Agents\n\n## Skills\n\n${good}, \`gone\`\n`);
    result = run(root, "lint:skills");
    assert.equal(result.exit, 1);
    assert.match(result.output, /AGENTS\.md skills list names gone, which is not a skill folder under skills\//);
    write(root, "AGENTS.md", `# Agents\r\n\r\n## Skills\r\n\r\n${good}\r\n\r\n## Next\r\n\r\n- \`elsewhere\` is not checked\r\n`);
    result = run(root, "lint:skills");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /AGENTS\.md names each shipped skill \(2 skills\)/);
    // An adopter's own AGENTS.md may list them any way it likes, feat-070's list included.
    for (const list of [
      "- `alpha` — Use when alpha is needed.\n- `beta` — Use when beta is needed.",
      "* `alpha`\n* `beta`",
      "1. `alpha`\n2. `beta`",
      "- Ours\n  - `alpha`\n  - `beta`",
      "- Before a feature: `alpha`,\n  `beta`",
      "| Skill | When |\n|---|---|\n| `alpha` | first |\n| `beta` | then |",
      "Use `alpha` and `beta`.\n\n- Note: `make` mirrors npm\n- Load one with `npm run skill`, not `cat`",
    ]) {
      write(root, "AGENTS.md", `# Agents\n\n## Skills\n\n${list}\n`);
      result = run(root, "lint:skills");
      assert.equal(result.exit, 0, `${list}: ${result.output}`);
      write(root, "AGENTS.md", `# Agents\n\n## Skills\n\n${list.replaceAll("`beta`", "`gone`")}\n`);
      result = run(root, "lint:skills");
      assert.equal(result.exit, 1, list);
      assert.match(result.output, /must name the beta skill/);
      if (!list.startsWith("Use")) assert.match(result.output, /names gone, which is not a skill folder/, list);
    }
  } finally {
    cleanup(root);
  }
});

test("lint: every shipped skill says when to use it and AGENTS.md names each one (feat-070, feat-080)", () => {
  // An adopter's project skills count among the skills validated, not among the shipped ones.
  const repo = path.resolve(path.dirname(RUNNER), "..");
  const result = run(repo, "lint:skills");
  assert.equal(result.exit, 0, result.output);
  const folders = readdirSync(path.join(repo, "skills"), { withFileTypes: true }).filter((entry) => entry.isDirectory() && !entry.name.startsWith("."));
  const shipped = JSON.parse(readFileSync(path.join(repo, ".harness", "manifest.json"), "utf8")).shippedSkills;
  assert.match(result.output, new RegExp(`Skills validated \\(${folders.length} skills\\)`));
  assert.match(result.output, new RegExp(`AGENTS\\.md names each shipped skill \\(${shipped.length} skills\\)`));
});

// ---- feat-071 (D-078): harness skills also appear as Claude Code native skills ----

const wrapperSkill = (name, description) => `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\n\n## When to Use\n\n- x\n`;

function frontmatterOf(text) {
  const block = text.match(/^---\n([\s\S]*?)\n---\n/)[1];
  return Object.fromEntries(block.split("\n").map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 1).trim()]));
}

test("skills-sync: one wrapper per skill with its name and description, a body naming npm run skill -- <name>; extra wrappers go, hand-written entries stay (feat-071)", () => {
  const root = fixture();
  try {
    // A colon in a description must survive YAML parsing, so it is written as a quoted string.
    write(root, "skills/alpha/SKILL.md", wrapperSkill("alpha", "Use when alpha is needed: the first skill."));
    write(root, "skills/beta/SKILL.md", wrapperSkill("beta", "Use when beta is needed."));
    write(root, ".claude/skills/mine/SKILL.md", "---\nname: mine\ndescription: my own Claude Code skill\n---\nMine.\n");
    let result = run(root, "skills-sync");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /wrote \.claude\/skills\/alpha\/SKILL\.md/);
    for (const [name, description] of [["alpha", "Use when alpha is needed: the first skill."], ["beta", "Use when beta is needed."]]) {
      const text = readFileSync(path.join(root, ".claude", "skills", name, "SKILL.md"), "utf8");
      const fields = frontmatterOf(text);
      assert.equal(fields.name, name);
      assert.equal(JSON.parse(fields.description), description);
      assert.ok(text.includes(`npm run skill -- ${name}`), text);
    }
    assert.equal(readFileSync(path.join(root, ".claude", "skills", "mine", "SKILL.md"), "utf8"), "---\nname: mine\ndescription: my own Claude Code skill\n---\nMine.\n");

    // A skill folder that goes takes its wrapper with it; the hand-written entry stays.
    rmSync(path.join(root, "skills", "beta"), { recursive: true });
    result = run(root, "skills-sync");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /removed \.claude\/skills\/beta\/SKILL\.md/);
    assert.equal(existsSync(path.join(root, ".claude", "skills", "beta")), false);
    assert.equal(existsSync(path.join(root, ".claude", "skills", "mine", "SKILL.md")), true);
    result = run(root, "skills-sync");
    assert.match(result.output, /\(0 changed\)/);

    // A description already quoted in YAML is the text between its quotes, not quoted twice.
    write(root, "skills/dq/SKILL.md", wrapperSkill("dq", '"Use when quoting: a \\"double\\" colon."'));
    write(root, "skills/sq/SKILL.md", wrapperSkill("sq", "'Use when quoting: it''s single.'"));
    assert.equal(run(root, "skills-sync").exit, 0);
    const description = (name) => JSON.parse(frontmatterOf(readFileSync(path.join(root, ".claude", "skills", name, "SKILL.md"), "utf8")).description);
    assert.equal(description("dq"), 'Use when quoting: a "double" colon.');
    assert.equal(description("sq"), "Use when quoting: it's single.");
  } finally {
    cleanup(root);
  }
});

test("lint: .claude/skills/ must match skills/ — a missing, stale or extra wrapper fails, naming the file; skills-sync makes it pass (feat-071)", () => {
  const root = fixture();
  try {
    write(root, "skills/alpha/SKILL.md", wrapperSkill("alpha", "Use when alpha is needed."));
    let result = run(root, "lint:skill-wrappers");
    assert.equal(result.exit, 1);
    assert.match(result.output, /\.claude\/skills\/alpha\/SKILL\.md is missing: run npm run skills-sync/);
    assert.equal(run(root, "skills-sync").exit, 0);
    result = run(root, "lint:skill-wrappers");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /match skills\/ \(1 skills\)/);

    // A CRLF checkout of an unchanged wrapper is not stale.
    const wrapper = path.join(root, ".claude", "skills", "alpha", "SKILL.md");
    writeFileSync(wrapper, readFileSync(wrapper, "utf8").replace(/\n/g, "\r\n"));
    assert.equal(run(root, "lint:skill-wrappers").exit, 0);

    write(root, "skills/alpha/SKILL.md", wrapperSkill("alpha", "Use when alpha is needed, reworded."));
    result = run(root, "lint:skill-wrappers");
    assert.equal(result.exit, 1);
    assert.match(result.output, /\.claude\/skills\/alpha\/SKILL\.md is stale .*: run npm run skills-sync/);
    assert.equal(run(root, "skills-sync").exit, 0);

    write(root, ".claude/skills/gone/SKILL.md", readFileSync(wrapper, "utf8").replace(/alpha/g, "gone"));
    result = run(root, "lint:skill-wrappers");
    assert.equal(result.exit, 1);
    assert.match(result.output, /\.claude\/skills\/gone\/SKILL\.md is extra .*: run npm run skills-sync/);
    assert.equal(run(root, "skills-sync").exit, 0);
    assert.equal(run(root, "lint:skill-wrappers").exit, 0);
  } finally {
    cleanup(root);
  }
});

test("skills-sync and lint never overwrite a hand-written .claude/skills entry that has a skill's name: they name it and fail (feat-071)", () => {
  const root = fixture();
  try {
    write(root, "skills/alpha/SKILL.md", wrapperSkill("alpha", "Use when alpha is needed."));
    write(root, "skills/beta/SKILL.md", wrapperSkill("beta", "Use when beta is needed."));
    const mine = "---\nname: alpha\ndescription: my own\n---\nMine.\n";
    write(root, ".claude/skills/alpha/SKILL.md", mine);
    let result = run(root, "skills-sync");
    assert.equal(result.exit, 1);
    assert.match(result.output, /\.claude\/skills\/alpha\/SKILL\.md was not written by npm run skills-sync but has the name of skills\/alpha: rename one of them/);
    assert.equal(readFileSync(path.join(root, ".claude", "skills", "alpha", "SKILL.md"), "utf8"), mine);
    assert.equal(existsSync(path.join(root, ".claude", "skills", "beta", "SKILL.md")), true, "the other wrappers are still written");
    result = run(root, "lint:skill-wrappers");
    assert.equal(result.exit, 1);
    assert.match(result.output, /was not written by npm run skills-sync/);
  } finally {
    cleanup(root);
  }
});

test("lint: this repository's .claude/skills/ matches skills/ (feat-071)", () => {
  const repo = path.resolve(path.dirname(RUNNER), "..");
  const result = run(repo, "lint:skill-wrappers");
  assert.equal(result.exit, 0, result.output);
  const folders = readdirSync(path.join(repo, "skills"), { withFileTypes: true }).filter((entry) => entry.isDirectory() && !entry.name.startsWith("."));
  assert.match(result.output, new RegExp(`match skills/ \\(${folders.length} skills\\)`));
});
