import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { adopt } from "../../scripts/create-harness.mjs";
import { RUNNER, fixture, write, run, cleanup, gitFeatureFixture, laneWorktreePathFor, cleanupLane, progressFixture, git, commitAll } from "./framework-check-helpers.mjs";

// ---- feat-052 (D-061): README contrasted with the repository ----------------

const GOOD_README = [
  "# Greeter",
  "",
  "[![CI](https://example.com/badge.svg)](https://example.com/ci)",
  "",
  "Greets people by name from the command line.",
  "",
  "<!-- a draft link that is not published yet: [demo](docs/demo.gif) -->",
  "",
  "## Install",
  "",
  "```bash",
  "npm install",
  "npm run check   # verify (make check works too; make and npm forms mirror each other)",
  "```",
  "",
  "## Usage",
  "",
  "Run `npm start` or `node app/greet.mjs`. Per-feature state lives in `.harness/state/<id>.json`; notes in `progress/NNN-YYYY-MM-DD.md`.",
  "See the [guide](docs/GUIDE.md#setup) and [the spec](https://example.com/spec).",
  "",
  "## License",
  "",
  "MIT",
  "",
].join("\n");

function readmeRepo(readme, { scripts = { check: "x", start: "x" }, makefile = "check:\n\t@echo ok\n", files = { "app/greet.mjs": "", "docs/GUIDE.md": "# Guide\n" } } = {}) {
  const root = fixture();
  write(root, "README.md", readme);
  write(root, "package.json", `${JSON.stringify({ name: "greeter", scripts }, null, 2)}\n`);
  if (makefile !== null) write(root, "Makefile", makefile);
  for (const [rel, content] of Object.entries(files)) write(root, rel, content);
  return root;
}

test("lint:readme: passes a conventional README whose commands, links and paths exist (feat-052)", () => {
  const root = readmeRepo(GOOD_README);
  try {
    const result = run(root, "lint:readme");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /README\.md follows the conventional structure and names only what exists/);
  } finally {
    cleanup(root);
  }
});

test("lint:readme: reports missing sections and claims the repository does not back, by line (feat-052)", () => {
  const readme = [
    "Greets people.",
    "",
    "## Usage",
    "",
    "```bash",
    "npm run deploy",
    "make release",
    "```",
    "",
    "Edit `app/missing.mjs`; read [the guide](docs/NOPE.md).",
    "",
  ].join("\n");
  const root = readmeRepo(readme);
  try {
    const result = run(root, "lint:readme");
    assert.equal(result.exit, 1, result.output);
    for (const expected of [
      /README\.md:3: start with exactly one level-1 title \(found 0\)/,
      /add an install section/,
      /add a License section/,
      /README\.md:6: "npm run deploy" names a script package\.json does not define/,
      /README\.md:7: "make release" names a target the Makefile does not define/,
      /README\.md:10: `app\/missing\.mjs` does not exist in the repository/,
      /README\.md:10: the link to docs\/NOPE\.md points to a file that does not exist/,
    ]) {
      assert.match(result.stderr, expected);
    }
    assert.doesNotMatch(result.stderr, /add a usage section/);
    // A title followed straight by a section (badges alone don't describe anything).
    write(root, "README.md", GOOD_README.replace("Greets people by name from the command line.\n", ""));
    assert.match(run(root, "lint:readme").stderr, /README\.md:1: add a short description of what the project does right after the title/);
  } finally {
    cleanup(root);
  }
});

test("lint:readme: ignores routes and slash-delimited identifiers that are not repository paths (#65)", () => {
  const readme = GOOD_README.replace(
    "Run `npm start` or `node app/greet.mjs`.",
    "Run `npm start` or `node app/greet.mjs`. The service answers `GET /health/live` and `GET /app/health` with `{\"status\": \"ok\"}`, `application/json`, `openai/gpt-4o-mini`, `groq/llama-3.1-8b-instant` and `pgvector/pgvector:pg17`.",
  );
  const root = readmeRepo(readme);
  try {
    const result = run(root, "lint:readme");
    assert.equal(result.exit, 0, result.output);
  } finally {
    cleanup(root);
  }
});

test("lint:readme: a path under a missing root directory is still reported when it reads as a path (#65)", () => {
  const readme = GOOD_README.replace(
    "Run `npm start` or `node app/greet.mjs`.",
    "Run `npm start` or `node app/greet.mjs`. Edit `aap/greet.mjs`, `src/components/` and `./lib/util`.",
  );
  const root = readmeRepo(readme);
  try {
    const result = run(root, "lint:readme");
    assert.equal(result.exit, 1, result.output);
    for (const missing of ["aap/greet.mjs", "src/components/", "./lib/util"]) {
      assert.match(result.stderr, new RegExp("`" + missing.replace(/[./]/g, "\\$&") + "` does not exist in the repository"));
    }
  } finally {
    cleanup(root);
  }
});

test("lint:readme: the README template create-harness places passes the contract in the adopter (feat-052)", () => {
  const root = fixture();
  try {
    adopt(root);
    if (!existsSync(path.join(root, "docs", "HARNESS.md"))) {
      spawnSync(process.execPath, [path.join(root, "scripts", "harness-docs.mjs")], { cwd: root, encoding: "utf8" });
    }
    const result = run(root, "lint:readme");
    assert.equal(result.exit, 0, result.output);
  } finally {
    cleanup(root);
  }
});

test("lint:readme: a README over 100 lines needs a table of contents (feat-052)", () => {
  const long = `${GOOD_README}${"\nMore detail.".repeat(90)}\n`;
  const root = readmeRepo(long);
  try {
    assert.match(run(root, "lint:readme").stderr, /a README over 100 lines needs a "Table of Contents" section/);
    write(root, "README.md", long.replace("## Install", "## Table of Contents\n\n- [Install](#install)\n\n## Install"));
    assert.equal(run(root, "lint:readme").exit, 0);
  } finally {
    cleanup(root);
  }
});

// ---- feat-053 (D-062): README command claims come only from shell fences ----

test("lint:readme: a fence tagged with a non-shell language is not read as commands (feat-053)", () => {
  const sample = [
    "Sample output:",
    "",
    "```text",
    "Finding: make the computed-target calls explicit before release.",
    "Then npm run nothing ever happens here.",
    "```",
    "",
    "```JSON",
    "{ \"note\": \"make sense of it\" }",
    "```",
    "",
  ].join("\n");
  const root = readmeRepo(GOOD_README.replace("## License", `${sample}## License`));
  try {
    const result = run(root, "lint:readme");
    assert.equal(result.exit, 0, result.output);
  } finally {
    cleanup(root);
  }
});

test("lint:readme: shell-tagged and untagged fences are still read as commands (feat-053)", () => {
  const readme = (fence) => GOOD_README.replace("## License", `${fence}\nmake release   # make nothing here\n\`\`\`\n\n## License`);
  const releaseLine = readme("```bash").split("\n").indexOf("make release   # make nothing here") + 1;
  for (const fence of ["```bash", "```Shell title=\"run\"", "```console", "```pwsh", "```"]) {
    const root = readmeRepo(readme(fence));
    try {
      const result = run(root, "lint:readme");
      assert.equal(result.exit, 1, `${fence}: ${result.output}`);
      assert.match(result.stderr, new RegExp(`README\\.md:${releaseLine}: "make release" names a target the Makefile does not define`), fence);
      assert.doesNotMatch(result.stderr, /"make nothing"/, `${fence}: a shell comment is not a command`);
    } finally {
      cleanup(root);
    }
  }
});

test("harness files are written with LF line endings on every OS", () => {
  const root = progressFixture([], [{ id: "feat-001", name: "First", state: "passing", evidence: "verified" }]);
  try {
    assert.equal(run(root, "add-feature", ["feat-002", "Second", "--depends", "feat-001"]).exit, 0);
    assert.equal(run(root, "activate", ["feat-002", "--skip-clarify"]).exit, 0);
    for (const rel of ["feature_list.json", ".harness/state/feat-002.json", "PROGRESS.md"]) {
      assert.equal(readFileSync(path.join(root, rel), "utf8").includes("\r"), false, `${rel} contains CR`);
    }
  } finally {
    cleanup(root);
  }
});

test("lint:ci-evidence: the framework's workflows must run evidence-check on pull requests with full history (feat-055)", () => {
  const root = fixture();
  const workflow = "on:\n  pull_request:\njobs:\n  check:\n    steps:\n      - uses: actions/checkout@v4\n        with:\n          fetch-depth: 0\n      - run: npm run evidence-check\n";
  try {
    write(root, ".harness/manifest.json", JSON.stringify({ frameworkRepository: true }));
    write(root, ".github/workflows/ci.yml", workflow);
    write(root, "templates/ci.yml", workflow);
    let result = run(root, "lint:ci-evidence");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /CI workflows run evidence-check on pull requests/);

    write(root, "templates/ci.yml", workflow.replace("      - run: npm run evidence-check\n", ""));
    result = run(root, "lint:ci-evidence");
    assert.equal(result.exit, 1);
    assert.match(result.output, /templates\/ci\.yml must run npm run evidence-check/);
    write(root, "templates/ci.yml", workflow.replace("fetch-depth: 0", "fetch-depth: 1"));
    assert.match(run(root, "lint:ci-evidence").output, /fetch-depth: 0/);

    // An adopter's ci.yml is its own: not inspected.
    write(root, ".harness/manifest.json", JSON.stringify({ frameworkRepository: false }));
    assert.equal(run(root, "lint:ci-evidence").exit, 0);
  } finally {
    cleanup(root);
  }
});

// ---- feat-061: new adopters ignore .env, so lanes copy it ----------------------

test("templates/gitignore: ignores .env and .env.* but not .env.example, and lane-new copies .env (feat-061)", () => {
  const root = gitFeatureFixture([{ id: "feat-001", state: "planned", dependencies: [], layers: [] }]);
  const lane = laneWorktreePathFor(root, "feat-001");
  try {
    write(root, ".gitignore", readFileSync(path.resolve(path.dirname(RUNNER), "..", "templates", "gitignore"), "utf8"));
    commitAll(root, "shipped gitignore");
    const ignored = (file) => spawnSync("git", ["check-ignore", "--no-index", "-q", file], { cwd: root }).status === 0;
    assert.ok(ignored(".env"));
    assert.ok(ignored(".env.local"));
    assert.ok(!ignored(".env.example"), ".env.example stays tracked as the template of the variables");

    write(root, ".env", "SECRET=1\n");
    const result = run(root, "lane-new", ["feat-001"]);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /Copied \.env from the main checkout/);
    assert.equal(readFileSync(path.join(lane, ".env"), "utf8"), "SECRET=1\n");
  } finally {
    cleanupLane(root, lane);
  }
});

test("lint:readme: a link with a stray % is reported, not a URIError crash (#120)", () => {
  const root = readmeRepo(GOOD_README.replace("See the [guide](docs/GUIDE.md#setup)", "See the [guide](docs/100%.md)"));
  try {
    const result = run(root, "lint:readme");
    assert.equal(result.exit, 1, result.output);
    assert.match(result.stderr, /the link docs\/100%\.md is not a valid URL/);
    assert.doesNotMatch(result.output, /URIError/);
  } finally {
    cleanup(root);
  }
});
