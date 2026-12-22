import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { HARNESS_ROOT as ROOT, adopt } from "../../scripts/create-harness.mjs";
import { cleanup, fixture, run, write } from "./framework-check-helpers.mjs";

// AGENTS.md is a short contract that sends agents elsewhere for detail (feat-080, D-083). These
// tests break it one way at a time and check that lint names what broke.

const isFramework = JSON.parse(readFileSync(path.join(ROOT, ".harness", "manifest.json"), "utf8")).frameworkRepository === true;
const frameworkOnly = { skip: isFramework ? false : "only the framework repository ships AGENTS.md" };

// A project as create-harness leaves it, with the given text as its AGENTS.md.
function project({ framework = false } = {}) {
  const root = fixture();
  spawnSync("git", ["init", "-q"], { cwd: root });
  adopt(root, { skipExisting: true });
  if (framework) {
    const file = path.join(root, ".harness", "manifest.json");
    writeFileSync(file, `${JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), frameworkRepository: true }, null, 2)}\n`, "utf8");
  }
  return root;
}

const shipped = () => readFileSync(path.join(ROOT, "AGENTS.md"), "utf8").replace(/\r\n/g, "\n");

// ---- Mandatory safeguards ----

// [a line AGENTS.md must have, what lint must say when that line is gone]. Written from the
// declared behavior, not from the runner's list, so a safeguard dropped from both still fails here.
const SAFEGUARDS = [
  ["**Confirm working directory**", "confirm the working directory and read this file"],
  ["Read `docs/STANDARDS.md` at every session start", "read docs/STANDARDS.md"],
  ["**Run `./init.sh`**", "run ./init.sh"],
  ["**Follow the session brief**", "follow the session brief"],
  ["**Know the skills**", "know the skills"],
  ["**Check for parallel work**", "check for parallel work"],
  ["**Review recent commits**", "review recent commits"],
  ["**A human approves scope**", "a human approves scope"],
  ["**Clarify before activating**", "clarify before activating"],
  ["**WIP=1**", "WIP=1"],
  ["**WIP=1**", "parallel lanes need human approval"],
  ["**The declared behavior is the spec**", "the declared behavior is the spec"],
  ["**Independent review before the gate**", "independent review before the gate"],
  ["run `npm run check` before every commit", "MUST run the check before every commit"],
  ["mark a feature as `passing` manually", "MUST NOT mark passing manually"],
  ["before `verify-feature`", "MUST commit before verify-feature"],
  ["skip verification layers", "MUST NOT skip verification layers"],
  ["add session notes under `progress/`", "MUST write the session note"],
  ["update `README.md` after a feature passes", "MUST update README.md"],
  ["keep features completable in a single session", "MUST fit a feature in one session"],
  ["clean up at every session end", "MUST clean up at session end"],
  ["runs every layer in order", "the layer order"],
  ["SKIP does not", "SKIP is not verified"],
  ["A feature is done only when", "when a feature is done"],
  ["Files are the source of truth", "files are the source of truth"],
  ["- **merge**:", "autonomy: merge"],
  ["- **merge**:", "never merge by hand past a red check"],
  ["- **continue**:", "autonomy: continue"],
  ["- **freshSessionPerFeature**:", "autonomy: freshSessionPerFeature"],
  ["- **stopFor**:", "autonomy: stop for spend"],
  ["- **stopFor**:", "autonomy: stop for destructive"],
  ["New scope always needs a person", "autonomy: new scope needs a person"],
  ["Only a person starts `npm run run-plan`", "autonomy: only a person starts run-plan"],
  ["Requirement unclear", "ask when a requirement is unclear"],
  ["The same failure twice", "escalate a repeated failure"],
  ["Follow the `session-handoff` skill", "end the session with session-handoff and clean-check"],
  ["**If running low on context**", "stop when context runs low"],
];

test("lint: removing any mandatory safeguard from AGENTS.md fails and names it (feat-080)", frameworkOnly, () => {
  const root = project({ framework: true });
  try {
    const baseline = run(root, "lint:agents-safeguards");
    assert.equal(baseline.exit, 0, baseline.output);
    // Every safeguard lint knows has a removal case here: four of the five stops share a line, so
    // they are removed one by one below.
    const names = new Set([...SAFEGUARDS.map(([, name]) => name), "redeclare", "gate-fails-twice", "ci-fails-twice"]);
    assert.match(baseline.output, new RegExp(`mandatory safeguards \\(${names.size}\\)`));
    const text = shipped();
    for (const [needle, name] of SAFEGUARDS) {
      const lines = text.split("\n");
      const kept = lines.filter((line) => !line.includes(needle));
      assert.ok(kept.length < lines.length, `AGENTS.md has no line with: ${needle}`);
      write(root, "AGENTS.md", kept.join("\n"));
      const result = run(root, "lint:agents-safeguards");
      assert.equal(result.exit, 1, `removing "${needle}" passed`);
      assert.ok(result.output.includes(name), `removing "${needle}" should name "${name}": ${result.output}`);
    }
    // Part of a line can go too: one stop, or the clause that says who may skip the review.
    for (const [phrase, name] of [
      ["`spend`", "autonomy: stop for spend"],
      ["`redeclare`", "autonomy: stop for redeclare"],
      ["`gate-fails-twice`", "autonomy: stop for gate-fails-twice"],
      ["`ci-fails-twice`", "autonomy: stop for ci-fails-twice"],
      ["`destructive`", "autonomy: stop for destructive"],
      ["Only a person uses `--skip-review`", "independent review before the gate"],
      ["Never merge by hand", "never merge by hand past a red check"],
      ["where it cannot, stop and report the prompt", "autonomy: freshSessionPerFeature"],
    ]) {
      assert.ok(text.includes(phrase), phrase);
      // The Working Rules name redeclare too; only the Autonomy section's list is the limit.
      const [head, autonomy] = text.split(/(?=## Autonomy)/);
      write(root, "AGENTS.md", autonomy.includes(phrase) ? head + autonomy.replace(phrase, "") : text.replace(phrase, ""));
      const result = run(root, "lint:agents-safeguards");
      assert.equal(result.exit, 1, `removing "${phrase}" passed`);
      assert.ok(result.output.includes(name), result.output);
    }
  } finally {
    cleanup(root);
  }
});

test("lint: a safeguard counts only in its own section, a CRLF file reads the same, and the full lint runs the check (feat-080)", frameworkOnly, () => {
  const root = project({ framework: true });
  try {
    write(root, "AGENTS.md", shipped().replace(/\n/g, "\r\n"));
    assert.equal(run(root, "lint:agents-safeguards").exit, 0, "CRLF");
    const line = shipped().split("\n").find((entry) => entry.includes("**WIP=1**"));
    write(root, "AGENTS.md", `${shipped().replace(`${line}\n`, "")}\n## Notes\n\n${line}\n`);
    assert.match(run(root, "lint:agents-safeguards").output, /WIP=1/);
    // A comment is not an instruction an agent has to follow.
    write(root, "AGENTS.md", shipped().replace(line, `<!-- ${line} -->`));
    assert.match(run(root, "lint:agents-safeguards").output, /WIP=1/);
    // init.sh's flag turns the unfilled-docs failure into a warning, so lint reaches this check.
    assert.match(run(root, "lint", [], { CW_INIT_SH: "1" }).output, /AGENTS\.md is missing .*WIP=1/s);
  } finally {
    cleanup(root);
  }
});

test("lint: an adopter's own AGENTS.md is not checked for the framework's safeguards (feat-080)", () => {
  const root = project();
  try {
    write(root, "AGENTS.md", "# Our own agent rules\n");
    const result = run(root, "lint:agents-safeguards");
    assert.equal(result.exit, 0, result.output);
    assert.equal(result.output, "");
  } finally {
    cleanup(root);
  }
});

// ---- Routes to the commands and the skills ----

test("lint: AGENTS.md must lead to npm run help and docs/HARNESS.md, and need not list every command (feat-080)", () => {
  const root = project();
  try {
    write(root, "AGENTS.md", "# Agents\n\n`npm run help` describes every command; `docs/HARNESS.md` lists them.\n");
    let result = run(root, "lint:command-surfaces");
    assert.equal(result.exit, 0, result.output);
    write(root, "AGENTS.md", "# Agents\n\n`docs/HARNESS.md` lists the commands.\n");
    result = run(root, "lint:command-surfaces");
    assert.equal(result.exit, 1);
    assert.match(result.output, /AGENTS\.md must lead to the commands: it does not name npm run help/);
    write(root, "AGENTS.md", "# Agents\n\n`npm run help` describes every command.\n");
    result = run(root, "lint:command-surfaces");
    assert.equal(result.exit, 1);
    assert.match(result.output, /AGENTS\.md must lead to the commands: it does not name docs\/HARNESS\.md/);
    // npm run helper is another command, and a comment leads nowhere.
    write(root, "AGENTS.md", "# Agents\n\n`npm run helper`, `docs/HARNESS.md`\n");
    assert.match(run(root, "lint:command-surfaces").output, /does not name npm run help/);
    write(root, "AGENTS.md", "# Agents\n\n<!-- npm run help, docs/HARNESS.md, npm run skill -- <name> -->\n");
    assert.match(run(root, "lint:command-surfaces").output, /does not name npm run help/);
    assert.equal(run(root, "lint:agents-skill-command").exit, 1);
  } finally {
    cleanup(root);
  }
});

// The inventory replaces AGENTS.md's list, so nothing may be missing from it.
test("npm run help describes every make target and npm script the harness ships (feat-080)", frameworkOnly, () => {
  const help = run(ROOT, "help").stdout;
  const targets = [...readFileSync(path.join(ROOT, "Makefile"), "utf8").matchAll(/^([A-Za-z][\w-]*):/gm)].map((match) => match[1]);
  const scripts = Object.keys(JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")).scripts);
  assert.ok(targets.length > 40, "the Makefile was read");
  // npm runs prepublishOnly itself when the package is published; nobody types it.
  const commands = [...new Set([...targets, ...scripts])].filter((name) => name !== "prepublishOnly");
  const undescribed = commands.filter((name) => !new RegExp(`^  ${name}(?![\\w-]).*\\S {2,}\\S|^  ${name} {2,}\\S`, "m").test(help));
  assert.deepEqual(undescribed, []);
});

test("npm run help lists only commands that run, each once, with the arguments they take (feat-080)", frameworkOnly, () => {
  const help = run(ROOT, "help").stdout;
  const makefile = readFileSync(path.join(ROOT, "Makefile"), "utf8").replace(/\r\n/g, "\n");
  const known = new Set([...makefile.matchAll(/^([A-Za-z][\w-]*):/gm)].map((match) => match[1]));
  for (const script of Object.keys(JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")).scripts)) known.add(script);
  const [commands, runner] = help.split("node scripts/framework-check.mjs <command>");
  assert.ok(runner, "help lists the runner's own commands apart");
  const entries = (text) => [...text.matchAll(/^  ([a-z][\w-]*)(?= ).*$/gm)].filter((match) => match[1] !== "npm");
  const names = entries(commands).map((match) => match[1]);
  assert.deepEqual(names.filter((name) => !known.has(name)), []);
  assert.deepEqual(names.filter((name, index) => names.indexOf(name) !== index), []);
  // Every variable a make target reads is on that target's line.
  for (const [, target, recipe] of makefile.matchAll(/^([A-Za-z][\w-]*):.*\n((?:\t.*\n?)*)/gm)) {
    const line = entries(commands).find((match) => match[1] === target)[0];
    for (const [, variable] of recipe.matchAll(/\$\((?:if \$\()?([A-Z_]+)\)/g)) assert.ok(line.includes(`${variable}=`), `${target}: ${variable}`);
  }
  for (const flag of ["--allow-dirty", "--skip-clarify", "--days", "--json", "--older-than", "--base", "--record"]) assert.ok(help.includes(flag), flag);
  // The runner's own commands are neither make targets nor npm scripts, and each one is a mode.
  const modes = entries(runner).map((match) => match[1]);
  assert.ok(modes.includes("progress-new"));
  assert.deepEqual(modes.filter((name) => known.has(name)), []);
  const root = project();
  try {
    write(root, "AGENTS.md", `# Agents\n\n${modes.map((name) => `\`node scripts/framework-check.mjs ${name}\``).join(", ")}\n`);
    const result = run(root, "lint:agents-references");
    assert.equal(result.exit, 0, result.output);
  } finally {
    cleanup(root);
  }
});

// ---- Broken references ----

test("lint: AGENTS.md may name only commands, skills and files that exist (feat-080)", () => {
  const root = project();
  try {
    const cases = [
      ["Run `npm run no-such-script`.", /AGENTS\.md:3: "npm run no-such-script" names a script package\.json does not define/],
      ["Run `make no-such-target`.", /AGENTS\.md:3: "make no-such-target" names a target the Makefile does not define/],
      ["```bash\nnpm run no-such-script\n```", /AGENTS\.md:4: "npm run no-such-script"/],
      ["Read `docs/NOPE.md`.", /AGENTS\.md:3: `docs\/NOPE\.md` does not exist/],
      ["Read `NOPE.md`.", /AGENTS\.md:3: `NOPE\.md` does not exist/],
      ["See [the guide](docs/NOPE.md).", /AGENTS\.md:3: the link to docs\/NOPE\.md points to a file that does not exist/],
      ["Follow the `no-such-skill` skill.", /AGENTS\.md:3: `no-such-skill` is not a skill folder under skills\//],
      ["Load it with `npm run skill -- no-such-skill`.", /AGENTS\.md:3: `no-such-skill` is not a skill folder under skills\//],
      ["Load the `review` and `nope` skills.", /AGENTS\.md:3: `nope` is not a skill folder under skills\//],
      ["```bash\nnpm run skill -- no-such-skill\n```", /AGENTS\.md:4: `no-such-skill` is not a skill folder under skills\//],
      ["```bash\nnode scripts/no-such.mjs\n```", /AGENTS\.md:4: `scripts\/no-such\.mjs` does not exist/],
      ["```\ncat docs/NOPE.md\n```", /AGENTS\.md:4: `docs\/NOPE\.md` does not exist/],
      ["Edit `no-such.mjs`.", /AGENTS\.md:3: `no-such\.mjs` does not exist/],
      ["Edit `no-such.py`.", /AGENTS\.md:3: `no-such\.py` does not exist/],
      ["Edit `no-such.toml`.", /AGENTS\.md:3: `no-such\.toml` does not exist/],
      ["Run `node scripts/framework-check.mjs no-such-mode`.", /AGENTS\.md:3: "framework-check\.mjs no-such-mode" names a mode the runner does not have/],
      // The folder is another package only when the repository has it.
      ["Run `cd no-such-folder && npm run no-such-script`.", /AGENTS\.md:3: "npm run no-such-script"/],
    ];
    for (const [line, expected] of cases) {
      write(root, "AGENTS.md", `# Agents\n\n${line}\n`);
      const result = run(root, "lint:agents-references");
      assert.equal(result.exit, 1, `passed: ${line}`);
      assert.match(result.output, expected);
    }
    // Every problem in one run, not only the first.
    write(root, "AGENTS.md", "# Agents\n\nRead `docs/NOPE.md`.\nRun `npm run no-such-script`.\n");
    assert.match(run(root, "lint:agents-references").output, /docs\/NOPE\.md[\s\S]*no-such-script|no-such-script[\s\S]*docs\/NOPE\.md/);
  } finally {
    cleanup(root);
  }
});

test("lint: a missing harness command points to harness-upgrade --scripts-only (feat-080)", () => {
  const root = project();
  try {
    const file = path.join(root, "package.json");
    const pkg = JSON.parse(readFileSync(file, "utf8"));
    delete pkg.scripts.clarify;
    writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
    write(root, "AGENTS.md", "# Agents\n\nRun `npm run clarify -- <id>`.\n");
    const result = run(root, "lint:agents-references");
    assert.equal(result.exit, 1);
    assert.match(result.output, /"npm run clarify" names a script/);
    assert.match(result.output, /harness-upgrade\.mjs <dir> --scripts-only/);
  } finally {
    cleanup(root);
  }
});

test("lint: commands and paths of another package or outside the repository are not broken references (feat-080)", () => {
  const root = project();
  try {
    write(root, "web/package.json", JSON.stringify({ scripts: { "dev-web": "echo web" } }));
    const lines = [
      "`npm run --workspace=web dev-web`", "`npm run dev-web -w web`", "`npm run dev-web --prefix web`", "`npm run --prefix web dev-web`",
      "`pnpm run --filter web dev-web`", "`cd web && npm run dev-web`", "`cd web && make dev-web`", "`make -C web dev-web`",
      "```bash\ncd web\nnpm run dev-web\nnode src/main.mjs\n```",
      "`node ../framework/scripts/harness-upgrade.mjs`", "[issues](../../issues)", "Built with `Next.js`", "Types end in `.d.ts`, tests in `_test.go`",
    ];
    for (const line of lines) {
      write(root, "AGENTS.md", `# Agents\n\n${line}\n`);
      const result = run(root, "lint:agents-references");
      assert.equal(result.exit, 0, `${line}: ${result.output}`);
    }
    // Only that span or fence is aimed at the other package.
    write(root, "AGENTS.md", "# Agents\n\n`cd web && npm run dev-web`, then `npm run dev-web`\n");
    assert.equal(run(root, "lint:agents-references").exit, 1);
  } finally {
    cleanup(root);
  }
});

test("lint: placeholders and paths the harness creates later are not broken references (feat-080)", () => {
  const root = project();
  try {
    rmSync(path.join(root, ".harness", "logs"), { recursive: true, force: true });
    write(root, "AGENTS.md", [
      "# Agents",
      "",
      "Notes go to `progress/` as `progress/NNN-YYYY-MM-DD.md`; reviews to `.harness/reviews/<id>.md`.",
      "State is `.harness/state/<id>.json`, logs are in `.harness/logs/init/`, branches are `lane/<feature-id>`.",
      "Upgrades back up to `.harness/backups/`; a trace is `.harness/traces/session-start.json`.",
      "",
    ].join("\n"));
    const result = run(root, "lint:agents-references");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /PASS: AGENTS\.md names only commands, skills and files that exist/);
  } finally {
    cleanup(root);
  }
});

// ---- The AGENTS.md that ships ----

test("the shipped AGENTS.md passes its checks here and in a project create-harness just made (feat-080)", frameworkOnly, () => {
  const root = project();
  try {
    for (const where of [ROOT, root]) {
      for (const mode of ["lint:command-surfaces", "lint:skills", "lint:agents-skill-command", "lint:agents-references", "lint:must-rules"]) {
        const result = run(where, mode);
        assert.equal(result.exit, 0, `${mode} in ${where === ROOT ? "the framework" : "a new project"}: ${result.output}`);
      }
    }
    assert.equal(run(ROOT, "lint:agents-safeguards").exit, 0);
  } finally {
    cleanup(root);
  }
});

test("AGENTS.md keeps its eight MUST rules, repeats no skill description and leaves the autonomy file to the brief (feat-080)", frameworkOnly, () => {
  const text = shipped();
  assert.equal(text.match(/^- \*\*MUST( NOT)?\*\*/gm).length, 8);
  for (const name of JSON.parse(readFileSync(path.join(ROOT, ".harness", "manifest.json"), "utf8")).shippedSkills) {
    const description = readFileSync(path.join(ROOT, "skills", name, "SKILL.md"), "utf8").match(/^description: (.*?)\r?$/m)[1];
    assert.ok(!text.includes(description), `${name}'s description is repeated`);
  }
  const startup = text.split("## Startup Workflow")[1].split("\n## ")[0];
  assert.match(startup, /does not already list .*skills, run `npm run skill`/);
  assert.match(text.split("## Autonomy")[1].split("\n## ")[0], /The brief prints `\.harness\/autonomy\.json`/);
  assert.match(run(ROOT, "brief").stdout, /^Autonomy \(\.harness\/autonomy\.json\): merge /m);
});
