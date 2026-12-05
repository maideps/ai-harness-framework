import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { RUNNER, fixture, write, run, cleanup, forbidRule, forbidFixture, git } from "./framework-check-helpers.mjs";

// ---- Opt-in pre-commit hook (feat-043) -------------------------------------

// A git repository holding a copy of the runner (with scripts/hooks/), a lint script that fails
// while LINT_FAIL exists, and one forbid rule. Git's global and system config are replaced by a
// throwaway file, so the developer's own hooksPath or signing settings cannot leak in.
function hookFixture() {
  const root = forbidFixture([forbidRule()], { "src/app.mjs": "modernCall();\n" });
  cpSync(path.dirname(RUNNER), path.join(root, "scripts"), { recursive: true });
  write(root, "lint.mjs", "import { existsSync } from 'node:fs';\nif (existsSync('LINT_FAIL')) { console.log('lint found a problem'); process.exit(1); }\n");
  write(root, "package.json", `${JSON.stringify({
    name: "hooked",
    private: true,
    scripts: { lint: "node lint.mjs", "check-arch": "node scripts/framework-check.mjs check-arch" },
  }, null, 2)}\n`);
  const globalConfig = path.join(root, "..", `${path.basename(root)}.gitconfig`);
  writeFileSync(globalConfig, "[user]\n\tname = Test\n\temail = test@example.com\n[commit]\n\tgpgsign = false\n", "utf8");
  const env = { GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: "1" };
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd: root, encoding: "utf8", env: { ...process.env, ...env } });
    return { exit: result.status ?? 1, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
  };
  const commit = (message) => {
    git("add", "-A");
    return git("commit", "-q", "-m", message);
  };
  return { root, env, git, commit, done: () => { cleanup(root); rmSync(globalConfig, { force: true }); } };
}

test("hooks-install: commits run lint and the architecture rules, and a failing one is blocked (feat-043)", () => {
  const repo = hookFixture();
  try {
    const install = run(repo.root, "hooks-install", [], repo.env);
    assert.equal(install.exit, 0, install.output);
    assert.equal(repo.git("config", "--get", "core.hooksPath").output.trim(), "scripts/hooks");
    assert.equal(run(repo.root, "hooks-install", [], repo.env).exit, 0, "installing twice is a no-op");

    const clean = repo.commit("clean");
    assert.equal(clean.exit, 0, clean.output);
    assert.match(clean.output, /lint and architecture rules pass/);

    write(repo.root, "src/bad.js", "legacyCall();\n");
    const banned = repo.commit("banned pattern");
    assert.notEqual(banned.exit, 0, banned.output);
    assert.match(banned.output, /src\/bad\.js:1: legacyCall\(\);/);
    assert.match(banned.output, /Commit blocked: npm run check-arch failed/);

    rmSync(path.join(repo.root, "src", "bad.js"));
    write(repo.root, "LINT_FAIL", "x\n");
    const linted = repo.commit("lint failure");
    assert.notEqual(linted.exit, 0, linted.output);
    assert.match(linted.output, /Commit blocked: npm run lint failed/);
    assert.doesNotMatch(linted.output, /\[pre-commit\] npm run check-arch/, "a failing lint stops before the architecture rules");
    assert.equal(repo.git("log", "--oneline").output.trim().split("\n").length, 1, "only the clean commit landed");
  } finally {
    repo.done();
  }
});

test("hooks-install: never replaces a foreign core.hooksPath or switches the user's own hooks off (feat-043)", () => {
  const repo = hookFixture();
  try {
    repo.git("config", "core.hooksPath", ".githooks");
    const foreign = run(repo.root, "hooks-install", [], repo.env);
    assert.equal(foreign.exit, 1, foreign.output);
    assert.match(foreign.stderr, /core\.hooksPath already points at \.githooks, and it will not be replaced/);
    assert.match(foreign.stderr, /"scripts\/hooks\/pre-commit" \|\| exit 1/);
    assert.equal(repo.git("config", "--get", "core.hooksPath").output.trim(), ".githooks");
    assert.match(run(repo.root, "hooks-uninstall", [], repo.env).stdout, /points at \.githooks, not the harness hooks — left unchanged/);
    assert.equal(repo.git("config", "--get", "core.hooksPath").output.trim(), ".githooks");

    repo.git("config", "--unset", "core.hooksPath");
    write(repo.root, ".git/hooks/pre-commit", "#!/bin/sh\nexit 0\n");
    const own = run(repo.root, "hooks-install", [], repo.env);
    assert.equal(own.exit, 1, own.output);
    assert.match(own.stderr, /has hooks of your own \(pre-commit\) that core\.hooksPath would switch off/);
    assert.equal(repo.git("config", "--get", "core.hooksPath").exit, 1, "nothing was set");
  } finally {
    repo.done();
  }
});

test("hooks-uninstall: restores git's default hooks folder; outside git both commands fail clearly (feat-043)", () => {
  const repo = hookFixture();
  try {
    assert.equal(run(repo.root, "hooks-install", [], repo.env).exit, 0);
    const uninstall = run(repo.root, "hooks-uninstall", [], repo.env);
    assert.equal(uninstall.exit, 0, uninstall.output);
    assert.match(uninstall.stdout, /Removed the harness pre-commit hook/);
    assert.equal(repo.git("config", "--get", "core.hooksPath").exit, 1);
    assert.match(run(repo.root, "hooks-uninstall", [], repo.env).stdout, /not installed — nothing to do/);
  } finally {
    repo.done();
  }
  const outside = fixture();
  try {
    const result = run(outside, "hooks-install", [], { GIT_CEILING_DIRECTORIES: path.dirname(outside) });
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /not a git repository — run git init first/);
  } finally {
    cleanup(outside);
  }
});

// ---- feat-058 (D-068): opt-in push and commit-message hooks --------------------

// hookFixture plus a bare remote named origin, with the harness hooks installed.
function pushFixture() {
  const repo = hookFixture();
  const remote = `${repo.root}-remote.git`;
  spawnSync("git", ["init", "-q", "--bare", remote]);
  repo.git("init", "-q", "-b", "master");
  repo.git("remote", "add", "origin", remote);
  const install = run(repo.root, "hooks-install", [], repo.env);
  assert.equal(install.exit, 0, install.output);
  const first = repo.commit("feat: first");
  assert.equal(first.exit, 0, first.output);
  const push = (args, env = {}) => {
    const result = spawnSync("git", ["push", ...args], { cwd: repo.root, encoding: "utf8", env: { ...process.env, ...repo.env, ...env } });
    return { exit: result.status ?? 1, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
  };
  return { ...repo, push, done: () => { repo.done(); rmSync(remote, { recursive: true, force: true }); } };
}

test("pre-push: a push to the default branch is refused naming it; a feature branch pushes; the override lets it through (feat-058)", () => {
  const repo = pushFixture();
  try {
    let result = repo.push(["-q", "origin", "master"], { HARNESS_ALLOW_DEFAULT_PUSH: "" });
    assert.notEqual(result.exit, 0, result.output);
    assert.match(result.output, /Push blocked: master is the default branch of origin/);
    assert.match(result.output, /HARNESS_ALLOW_DEFAULT_PUSH=1/);
    assert.equal(spawnSync("git", ["ls-remote", "--heads", "origin"], { cwd: repo.root, encoding: "utf8" }).stdout.trim(), "", "nothing reached the remote");

    repo.git("checkout", "-q", "-b", "feat/x");
    result = repo.push(["-q", "origin", "feat/x"]);
    assert.equal(result.exit, 0, result.output);

    result = repo.push(["-q", "origin", "feat/x:main"]);
    assert.notEqual(result.exit, 0, "main is default too while the remote has no HEAD ref");
    assert.match(result.output, /Push blocked: main is the default branch/);

    result = repo.push(["-q", "origin", "master"], { HARNESS_ALLOW_DEFAULT_PUSH: "1" });
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /allowed by HARNESS_ALLOW_DEFAULT_PUSH=1/);

    // A remote whose HEAD names trunk: only trunk is the default.
    repo.push(["-q", "origin", "feat/x:trunk"]);
    repo.git("fetch", "-q", "origin");
    repo.git("remote", "set-head", "origin", "trunk");
    assert.equal(repo.push(["-q", "origin", "feat/x:master"]).exit, 0, "master is not the default once origin/HEAD names trunk");
    write(repo.root, "next.txt", "1\n");
    assert.equal(repo.commit("feat: next").exit, 0); // git skips pre-push when nothing is new
    assert.notEqual(repo.push(["-q", "origin", "feat/x:trunk"]).exit, 0);

    // hooks-uninstall removes the push hook along with the others.
    assert.equal(run(repo.root, "hooks-uninstall", [], repo.env).exit, 0);
    result = repo.push(["-q", "origin", "feat/x:trunk"]);
    assert.equal(result.exit, 0, result.output);
    assert.equal(
      spawnSync("git", ["rev-parse", "origin/trunk"], { cwd: repo.root, encoding: "utf8" }).stdout.trim(),
      repo.git("rev-parse", "HEAD").output.trim(),
      "the new commit reached trunk once the hook was gone",
    );
  } finally {
    repo.done();
  }
});

test("commit-msg: enabled rules refuse a subject, a long subject and a forbidden line by name; merges and disabled rules pass (feat-058)", () => {
  const repo = pushFixture();
  try {
    // Disabled (the shipped default): anything goes.
    write(repo.root, ".harness/commit-rules.json", `${JSON.stringify({ enabled: false, subjectPattern: "^feat: ", maxSubjectLength: 20, forbid: ["WIP"] })}\n`);
    let result = repo.commit("whatever WIP message that is long");
    assert.equal(result.exit, 0, result.output);

    write(repo.root, ".harness/commit-rules.json", `${JSON.stringify({ enabled: true, subjectPattern: "^(feat|fix): ", maxSubjectLength: 30, forbid: ["WIP"] })}\n`);
    result = repo.commit("feat: enable the rules");
    assert.equal(result.exit, 0, result.output);

    write(repo.root, "a.txt", "1\n");
    result = repo.commit("update a");
    assert.notEqual(result.exit, 0, result.output);
    assert.match(result.output, /Commit blocked by \.harness\/commit-rules\.json/);
    assert.match(result.output, /subjectPattern .* does not match the first line: "update a"/);

    result = repo.commit("feat: a subject that is far too long for the rule");
    assert.notEqual(result.exit, 0);
    assert.match(result.output, /maxSubjectLength 30: the first line has 49 characters/);

    result = spawnSync("git", ["commit", "-q", "-m", "fix: short", "-m", "still WIP here"], { cwd: repo.root, encoding: "utf8", env: { ...process.env, ...repo.env } });
    assert.notEqual(result.status, 0);
    assert.match(`${result.stdout}${result.stderr}`, /forbid WIP matches the line: "still WIP here"/);

    result = repo.commit("fix: a");
    assert.equal(result.exit, 0, result.output);

    // A merge git writes the message for is accepted.
    repo.git("checkout", "-q", "-b", "side", "HEAD~1");
    write(repo.root, "b.txt", "1\n");
    assert.equal(repo.commit("feat: side").exit, 0);
    repo.git("checkout", "-q", "master");
    const merge = spawnSync("git", ["merge", "--no-ff", "--no-edit", "side"], { cwd: repo.root, encoding: "utf8", env: { ...process.env, ...repo.env } });
    assert.equal(merge.status, 0, `${merge.stdout}${merge.stderr}`);
    assert.match(repo.git("log", "-1", "--format=%s").output, /^Merge branch 'side'/);
  } finally {
    repo.done();
  }
});

test("lint:commit-rules: a missing file passes; a malformed one fails naming the problem (feat-058)", () => {
  const root = fixture();
  try {
    assert.equal(run(root, "lint:commit-rules").exit, 0);
    const cases = [
      [{ subjectPattern: "x" }, /enabled must be true or false/],
      [{ enabled: true, subjectPattern: "(" }, /subjectPattern is not a valid regular expression/],
      [{ enabled: true, maxSubjectLength: 0 }, /maxSubjectLength must be a positive integer/],
      [{ enabled: true, forbid: "WIP" }, /forbid must be an array/],
      [{ enabled: true, forbid: ["ok", "["] }, /forbid\[1\] is not a valid regular expression/],
      [{ enabled: true, subject: "x" }, /unknown key\(s\): subject/],
    ];
    for (const [rules, message] of cases) {
      write(root, ".harness/commit-rules.json", JSON.stringify(rules));
      const result = run(root, "lint:commit-rules");
      assert.equal(result.exit, 1, JSON.stringify(rules));
      assert.match(result.output, message);
    }
    write(root, ".harness/commit-rules.json", readFileSync(path.resolve(path.dirname(RUNNER), "..", "templates", "commit-rules.json"), "utf8"));
    const shipped = run(root, "lint:commit-rules");
    assert.equal(shipped.exit, 0, shipped.output);
    assert.match(shipped.output, /valid \(disabled\)/);
  } finally {
    cleanup(root);
  }
});

test("commit-msg: forbid rules ignore the diff after git commit -v's scissors line (#107)", () => {
  const root = fixture();
  write(root, ".harness/commit-rules.json", `${JSON.stringify({ enabled: true, forbid: ["TODO"] })}\n`);
  const verbose = [
    "feat: add code",
    "",
    "# Please enter the commit message for your changes.",
    "# ------------------------ >8 ------------------------",
    "# Do not modify or remove the line above.",
    "diff --git a/app.js b/app.js",
    "+// TODO remove later",
    "",
  ].join("\n");
  write(root, "MSG_VERBOSE", verbose);
  write(root, "MSG_BODY", "feat: add code\n\nstill TODO here\n");
  try {
    const clean = run(root, "commit-msg", ["MSG_VERBOSE"], { GIT_CEILING_DIRECTORIES: path.dirname(root) });
    assert.equal(clean.exit, 0, clean.output);
    const blocked = run(root, "commit-msg", ["MSG_BODY"], { GIT_CEILING_DIRECTORIES: path.dirname(root) });
    assert.equal(blocked.exit, 1, blocked.output);
    assert.match(blocked.stderr, /forbid TODO matches the line: "still TODO here"/);
  } finally {
    cleanup(root);
  }
});
