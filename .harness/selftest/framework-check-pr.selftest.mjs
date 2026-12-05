import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { RUNNER, fixture, write, run, cleanup, progressFixture, git, commitAll, markPassing, ran, GH_STUB, prFixture, PLAN } from "./framework-check-helpers.mjs";

test("pr: pushes the branch, opens a pull request from the latest note, and enables auto-merge when merge is auto (feat-065)", () => {
  const repo = prFixture();
  try {
    const result = run(repo.root, "pr", [], repo.env);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /Pushed feat\/x to origin/);
    assert.match(result.output, /Opened https:\/\/example\.test\/pull\/7/);
    assert.match(result.output, /Auto-merge enabled/);
    assert.match(result.output, /continue is next-feature/);
    const remoteHead = spawnSync("git", ["rev-parse", "refs/heads/feat/x"], { cwd: repo.remote, encoding: "utf8" }).stdout.trim();
    assert.equal(remoteHead, git(repo.root, "rev-parse", "HEAD"), "the branch reached origin");
    const [list, create, merge] = repo.calls();
    assert.deepEqual(list.args.slice(0, 6), ["pr", "list", "--head", "feat/x", "--state", "open"]);
    assert.deepEqual(create.args.slice(0, 8), ["pr", "create", "--base", "master", "--head", "feat/x", "--title", "Ship the thing (feat-001)"]);
    assert.match(create.body, /- Goal: ship it\n- Completed: it shipped/);
    // By the pull request's URL, never the branch name: gh reads "123" as a PR number (#121).
    assert.deepEqual(merge.args, ["pr", "merge", "https://example.test/pull/7", "--auto", "--merge"]);
  } finally {
    repo.done();
  }
});

test("pr: reuses an open pull request; with merge ask it never enables auto-merge (feat-065)", () => {
  const repo = prFixture({ merge: "ask", next: "ask" });
  try {
    assert.equal(run(repo.root, "pr", [], repo.env).exit, 0);
    const result = run(repo.root, "pr", [], repo.env);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /Pull request already open: https:\/\/example\.test\/pull\/7/);
    assert.match(result.output, /merge is "ask"/);
    assert.match(result.output, /continue is "ask" .* stop here and report/);
    const verbs = repo.calls().map((call) => call.args[1]);
    assert.deepEqual(verbs, ["list", "create", "list"], "one pull request, no merge call");
  } finally {
    repo.done();
  }
});

test("pr: refuses the default branch; a missing gh or a refused auto-merge exit 0 with a message (feat-065)", () => {
  const repo = prFixture();
  try {
    git(repo.root, "checkout", "-q", "master");
    let result = run(repo.root, "pr", [], repo.env);
    assert.equal(result.exit, 1);
    assert.match(result.output, /master is the default branch/);
    git(repo.root, "checkout", "-q", "feat/x");

    result = run(repo.root, "pr", [], { ...repo.env, GH_BIN: "no-such-gh-binary-for-tests" });
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /gh not found .*feat\/x is pushed/);

    result = run(repo.root, "pr", [], { ...repo.env, GH_MERGE_EXIT: "1" });
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /GitHub refused auto-merge \(auto-merge is not allowed for this repository\); the pull request stays open/);
  } finally {
    repo.done();
  }
});

test("pr: continue next-feature is announced with merge ask too (#122)", () => {
  const repo = prFixture({ merge: "ask", next: "next-feature" });
  try {
    const result = run(repo.root, "pr", [], repo.env);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /merge is "ask"/);
    assert.match(result.output, /continue is next-feature/);
  } finally {
    repo.done();
  }
});

test("pr: a branch that leaves the session notes alone is described by its own commits, merges skipped (feat-074)", () => {
  const repo = prFixture();
  try {
    // The note reaches master, so a new branch from there has not touched it.
    git(repo.root, "checkout", "-q", "master");
    git(repo.root, "merge", "-q", "--ff-only", "feat/x");
    git(repo.root, "push", "-q", "origin", "master");
    git(repo.root, "checkout", "-q", "-b", "feat/y");
    write(repo.root, "a.txt", "a\n");
    commitAll(repo.root, "Upgrade the thing");
    git(repo.root, "checkout", "-q", "master");
    write(repo.root, "m.txt", "m\n");
    commitAll(repo.root, "Meanwhile on master");
    git(repo.root, "push", "-q", "origin", "master");
    git(repo.root, "checkout", "-q", "feat/y");
    git(repo.root, "merge", "-q", "--no-edit", "master");
    write(repo.root, "b.txt", "b\n");
    commitAll(repo.root, "Add the new commands");
    const result = run(repo.root, "pr", [], repo.env);
    assert.equal(result.exit, 0, result.output);
    const create = repo.calls().find((call) => call.args[1] === "create");
    assert.deepEqual(create.args.slice(0, 8), ["pr", "create", "--base", "master", "--head", "feat/y", "--title", "Upgrade the thing"]);
    assert.equal(create.body.trim(), "- Upgrade the thing\n- Add the new commands");
    assert.doesNotMatch(create.body, /Ship the thing|Meanwhile|Merge/);
  } finally {
    repo.done();
  }
});

test("pr: a branch that changes the latest session note still takes the pull request from it (feat-074)", () => {
  const repo = prFixture();
  try {
    git(repo.root, "checkout", "-q", "master");
    git(repo.root, "merge", "-q", "--ff-only", "feat/x");
    git(repo.root, "push", "-q", "origin", "master");
    git(repo.root, "checkout", "-q", "-b", "feat/z");
    write(repo.root, "progress/001-2026-12-01.md", "### Session 001 — 2026-12-01 — Ship the thing (feat-001)\n\n- Goal: ship it\n- Completed: it shipped, and the follow-up too\n");
    commitAll(repo.root, "Amend the note");
    const result = run(repo.root, "pr", [], repo.env);
    assert.equal(result.exit, 0, result.output);
    const create = repo.calls().find((call) => call.args[1] === "create");
    assert.equal(create.args[7], "Ship the thing (feat-001)");
    assert.match(create.body, /and the follow-up too/);
  } finally {
    repo.done();
  }
});

test("pr: a branch with no merge-base with the default branch takes the last commit (feat-074)", () => {
  const repo = prFixture();
  try {
    git(repo.root, "checkout", "-q", "--orphan", "feat/orphan");
    commitAll(repo.root, "Start over from nothing");
    const result = run(repo.root, "pr", [], repo.env);
    assert.equal(result.exit, 0, result.output);
    const create = repo.calls().find((call) => call.args[1] === "create");
    assert.equal(create.args[7], "Start over from nothing", "the note on the branch is not used without a merge-base");
  } finally {
    repo.done();
  }
});

test("pr: a harness in a subfolder of its git repository still finds the note its branch wrote (feat-074)", () => {
  const outer = fixture();
  const inner = progressFixture([], []);
  const sub = path.join(outer, "sub");
  cpSync(inner, sub, { recursive: true });
  cleanup(inner);
  const remote = `${outer}-origin.git`;
  try {
    spawnSync("git", ["init", "-q", "--bare", remote]);
    git(outer, "init", "-q", "-b", "master");
    git(outer, "config", "user.email", "test@example.com");
    git(outer, "config", "user.name", "Test");
    git(outer, "remote", "add", "origin", remote);
    commitAll(outer, "base");
    git(outer, "push", "-q", "origin", "master");
    git(outer, "checkout", "-q", "-b", "feat/sub");
    write(sub, "progress/001-2026-12-01.md", "### Session 001 — 2026-12-01 — Ship from a subfolder (feat-001)\n\n- Goal: ship it\n");
    commitAll(outer, "work");
    write(outer, "gh-stub.mjs", GH_STUB);
    const env = { GH_BIN: path.join(outer, "gh-stub.mjs"), GH_LOG: path.join(outer, "gh.log"), GH_STATE: path.join(outer, "gh-state.json") };
    const result = run(sub, "pr", [], env);
    assert.equal(result.exit, 0, result.output);
    const create = readFileSync(env.GH_LOG, "utf8").trim().split("\n").map((line) => JSON.parse(line)).find((call) => call.args[1] === "create");
    assert.equal(create.args[7], "Ship from a subfolder (feat-001)");
  } finally {
    cleanup(outer);
    rmSync(remote, { recursive: true, force: true });
  }
});

test("lint:autonomy and the brief: shipped default valid, bad values and dropped safety stops rejected (feat-065)", () => {
  const root = progressFixture([], []);
  try {
    let result = run(root, "brief");
    assert.match(result.output, /Autonomy \(default policy\): merge ask, continue ask; always stop for spend, redeclare, gate-fails-twice, ci-fails-twice, destructive/);
    write(root, ".harness/autonomy.json", readFileSync(path.resolve(path.dirname(RUNNER), "..", "templates", "autonomy.json"), "utf8"));
    result = run(root, "lint:autonomy");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /valid \(merge ask, continue ask\)/);
    const cases = [
      [{ merge: "always", continue: "ask", stopFor: ["spend", "destructive"] }, /merge must be "ask" or "auto"/],
      [{ merge: "auto", continue: "forever", stopFor: ["spend", "destructive"] }, /continue must be "ask" or "next-feature"/],
      [{ merge: "auto", continue: "ask", stopFor: ["spend"] }, /stopFor must keep destructive/],
      [{ merge: "auto", continue: "ask", stopFor: ["spend", "destructive", "boredom"] }, /unknown case\(s\): boredom/],
      [{ merge: "auto", continue: "ask", stopFor: ["spend", "destructive"], yolo: true }, /unknown key\(s\): yolo/],
    ];
    for (const [policy, message] of cases) {
      write(root, ".harness/autonomy.json", JSON.stringify(policy));
      result = run(root, "lint:autonomy");
      assert.equal(result.exit, 1, JSON.stringify(policy));
      assert.match(result.output, message);
    }
  } finally {
    cleanup(root);
  }
});

test("autonomy.json holding null or an array fails cleanly; OS files in progress/ and skills/ are ignored (#120)", () => {
  const root = progressFixture([], []);
  try {
    for (const content of ["null\n", "[]\n"]) {
      write(root, ".harness/autonomy.json", content);
      const result = run(root, "lint:autonomy");
      assert.equal(result.exit, 1, result.output);
      assert.match(result.stderr, /\.harness\/autonomy\.json must be a JSON object/);
      assert.doesNotMatch(result.output, /TypeError/);
    }
    rmSync(path.join(root, ".harness", "autonomy.json"));
    write(root, "progress/.DS_Store", "x");
    write(root, "progress/Thumbs.db", "x");
    const updated = run(root, "progress-update");
    assert.equal(updated.exit, 0, updated.output);
  } finally {
    cleanup(root);
  }
});

test("next: prints the next unblocked planned feature and the prompt that starts its session; never one with unmet dependencies (feat-067)", () => {
  const root = progressFixture([], PLAN({ "feat-001": ["passing"], "feat-002": ["planned", ["feat-003"]], "feat-003": ["planned", ["feat-001"]] }));
  try {
    git(root, "init", "-q", "-b", "master");
    git(root, "config", "user.email", "test@example.com");
    git(root, "config", "user.name", "Test");
    commitAll(root, "base");
    const result = run(root, "next");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /^Next: feat-003 — Name feat-003$/m, "feat-002 waits on feat-003, which is not passing");
    const prompt = /--- prompt for the next session ---\r?\n(.+)\r?\n--- end of prompt ---/.exec(result.stdout)?.[1] ?? "";
    assert.match(prompt, /Work on feat-003 — Name feat-003 .*only on that feature/);
    assert.match(prompt, /Read AGENTS\.md, run \.\/init\.sh and read the session brief/);
    assert.match(prompt, /branch from master/);
    assert.doesNotMatch(result.stdout, /feat-002 —/);
  } finally {
    cleanup(root);
  }
});

test("next: says the plan is done, lists what waiting features need, and refuses while a feature is active (feat-067)", () => {
  const cases = [
    [{ "feat-001": ["passing"] }, /^No planned feature left: the plan is done$/m],
    [{ "feat-001": ["blocked"], "feat-002": ["planned", ["feat-001"]] }, /^No planned feature can start: feat-002 \(needs feat-001\)$/m],
    [{ "feat-001": ["active"], "feat-002": ["planned"] }, /^feat-001 — Name feat-001 is active: finish it before starting another feature \(WIP=1\)$/m],
  ];
  for (const [states, message] of cases) {
    const root = progressFixture([], PLAN(states));
    try {
      const result = run(root, "next");
      assert.equal(result.exit, 0, result.output);
      assert.match(result.stdout, message);
      assert.doesNotMatch(result.stdout, /prompt for the next session/);
    } finally {
      cleanup(root);
    }
  }
});

test("pr: with continue next-feature it ends with the next session's prompt; freshSessionPerFeature decides where it starts (feat-067)", () => {
  for (const [fresh, intro] of [[undefined, /end this conversation and start the next feature in a new session/], [false, /freshSessionPerFeature is false — start the next feature in this conversation/]]) {
    const repo = prFixture();
    try {
      write(repo.root, "feature_list.json", `${JSON.stringify({ features: PLAN({ "feat-001": ["passing"], "feat-002": ["planned", ["feat-001"]] }).map(({ state, ...feature }) => feature) })}\n`);
      write(repo.root, ".harness/state/feat-001.json", `${JSON.stringify({ state: "passing", evidence: "" })}\n`);
      const policy = JSON.parse(readFileSync(path.join(repo.root, ".harness/autonomy.json"), "utf8"));
      write(repo.root, ".harness/autonomy.json", JSON.stringify(fresh === undefined ? policy : { ...policy, freshSessionPerFeature: fresh }));
      commitAll(repo.root, "plan");
      const result = run(repo.root, "pr", [], repo.env);
      assert.equal(result.exit, 0, result.output);
      assert.match(result.stdout, intro);
      assert.match(result.stdout, /--- prompt for the next session ---\r?\nWork on feat-002 — Name feat-002 .*Create feat-002's branch from feat\/x\./);
    } finally {
      repo.done();
    }
  }
  const repo = prFixture({ next: "ask" });
  try {
    write(repo.root, "feature_list.json", `${JSON.stringify({ features: PLAN({ "feat-001": ["planned"] }).map(({ state, ...feature }) => feature) })}\n`);
    commitAll(repo.root, "plan");
    const result = run(repo.root, "pr", [], repo.env);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /For a person: the prompt that starts the next feature's session:\r?\n--- prompt for the next session ---\r?\nWork on feat-001/);
  } finally {
    repo.done();
  }
});

test("lint:autonomy: freshSessionPerFeature is a boolean, true when absent; the shipped default sets it true (feat-067)", () => {
  const root = progressFixture([], []);
  try {
    const shipped = JSON.parse(readFileSync(path.resolve(path.dirname(RUNNER), "..", "templates", "autonomy.json"), "utf8"));
    assert.equal(shipped.freshSessionPerFeature, true);
    assert.match(run(root, "brief").stdout, /freshSessionPerFeature true/, "the default policy");
    const base = { merge: "ask", continue: "ask", stopFor: ["spend", "destructive"] };
    for (const [value, shown] of [[undefined, "true"], [true, "true"], [false, "false"]]) {
      write(root, ".harness/autonomy.json", JSON.stringify(value === undefined ? base : { ...base, freshSessionPerFeature: value }));
      const result = run(root, "lint:autonomy");
      assert.equal(result.exit, 0, result.output);
      assert.match(result.output, new RegExp(`freshSessionPerFeature ${shown}`));
    }
    for (const value of ["yes", 1, null]) {
      write(root, ".harness/autonomy.json", JSON.stringify({ ...base, freshSessionPerFeature: value }));
      const result = run(root, "lint:autonomy");
      assert.equal(result.exit, 1, JSON.stringify(value));
      assert.match(result.output, /freshSessionPerFeature must be true or false/);
    }
  } finally {
    cleanup(root);
  }
});

test("pr: without gh it still prints the continue policy and the next session's prompt (feat-067)", () => {
  const repo = prFixture();
  try {
    write(repo.root, "feature_list.json", `${JSON.stringify({ features: PLAN({ "feat-001": ["planned"] }).map(({ state, ...feature }) => feature) })}\n`);
    commitAll(repo.root, "plan");
    const result = run(repo.root, "pr", [], { ...repo.env, GH_BIN: "no-such-gh-binary-for-tests" });
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /gh not found[^\n]*\n[^\n]*continue is next-feature[^\n]*\n[^\n]*end this conversation[^\n]*\n--- prompt for the next session ---\r?\nWork on feat-001/);
  } finally {
    repo.done();
  }
});

test("next: a dependency passing with stale evidence is named as such, and only unmet dependencies are listed (feat-067)", () => {
  const root = progressFixture([], PLAN({ "feat-001": ["passing"], "feat-002": ["passing"], "feat-003": ["planned", ["feat-001", "feat-002"]] }));
  try {
    markPassing(root, "feat-001", "abc1234");
    const result = run(root, "next");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /^No planned feature can start: feat-003 \(needs feat-001 \(passing, stale evidence: re-run verify-feature\)\)$/m);
  } finally {
    cleanup(root);
  }
});

// ---- feat-072: run the plan unattended ----------------------------------------------------

// A stub Claude Code: records its arguments and whether it ran inside run-plan, prints a line
// into the session log, then by STUB_MODE marks the offered feature passing and commits it
// (pass), does the same on a new branch feat/<id> (branch), leaves it active (active), exits 3
// (fail), or does nothing (noop), so run-plan is offered the same feature again.
const CLAUDE_STUB = `import { appendFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
const args = process.argv.slice(2);
appendFileSync(process.env.STUB_LOG, JSON.stringify({ args, runPlan: process.env.HARNESS_RUN_PLAN ?? null }) + "\\n");
const id = /Work on (feat-\\d+)/.exec(args[args.indexOf("-p") + 1] ?? "")?.[1];
console.log("stub session for " + id);
const mode = process.env.STUB_MODE || "pass";
if (mode === "fail") process.exit(3);
if (mode === "noop") process.exit(0);
if (mode === "branch") execFileSync("git", ["checkout", "-q", "-b", "feat/" + id]);
writeFileSync(".harness/state/" + id + ".json", JSON.stringify({ state: mode === "active" ? "active" : "passing", evidence: "" }) + "\\n");
execFileSync("git", ["add", "-A"]);
execFileSync("git", ["commit", "-q", "-m", "finish " + id]);
`;

function runPlanFixture(states) {
  const root = progressFixture([], PLAN(states));
  git(root, "init", "-q", "-b", "master");
  git(root, "config", "user.email", "test@example.com");
  git(root, "config", "user.name", "Test");
  write(root, ".stub/claude-stub.mjs", CLAUDE_STUB);
  write(root, ".gitignore", ".stub/\n");
  commitAll(root, "base");
  const env = (mode = "pass") => ({ CLAUDE_BIN: path.join(root, ".stub", "claude-stub.mjs"), STUB_LOG: path.join(root, ".stub", "calls.log"), STUB_MODE: mode });
  const calls = () => (existsSync(path.join(root, ".stub", "calls.log")) ? readFileSync(path.join(root, ".stub", "calls.log"), "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);
  const logs = () => (existsSync(path.join(root, ".harness/logs/run-plan")) ? readdirSync(path.join(root, ".harness/logs/run-plan")).sort() : []);
  return { root, env, calls, logs };
}

const promptOf = (args) => args[args.indexOf("-p") + 1];

const RUN_PLAN_UNSET = { unset: ["HARNESS_RUN_PLAN"] };

test("run-plan: runs one session per feature in order with npm run next's prompt, follows the branch, logs each, and stops when the plan is done (feat-072)", () => {
  const plan = runPlanFixture({ "feat-001": ["planned"], "feat-002": ["planned", ["feat-001"]] });
  try {
    const firstPrompt = /--- prompt for the next session ---\r?\n(.+)\r?\n--- end of prompt ---/.exec(run(plan.root, "next").stdout)?.[1];
    assert.match(firstPrompt, /Create feat-001's branch from master\./);
    const result = run(plan.root, "run-plan", ["--max", "5", "--budget-usd", "2.5"], plan.env("branch"), RUN_PLAN_UNSET);
    assert.equal(result.exit, 0, result.output);
    const lines = result.stdout.trim().split(/\r?\n/);
    assert.match(lines[0], /^feat-001: exit 0, [\d.]+ m?s, log \.harness\/logs\/run-plan\/feat-001-\d{8}T\d{6}Z\.log$/);
    assert.match(lines[1], /^feat-002: exit 0, [\d.]+ m?s, log \.harness\/logs\/run-plan\/feat-002-\d{8}T\d{6}Z\.log$/);
    assert.equal(lines[2], "Stopped: No planned feature left: the plan is done");
    assert.equal(lines[3], "Summary: 2 session(s) run: feat-001 (exit 0), feat-002 (exit 0)");
    const [first, second] = plan.calls();
    assert.equal(plan.calls().length, 2);
    assert.equal(promptOf(first.args), firstPrompt, "the first session gets exactly the prompt npm run next printed");
    assert.equal(promptOf(second.args), firstPrompt.replaceAll("feat-001", "feat-002").replace("branch from master.", "branch from feat/feat-001."),
      "the second prompt is npm run next's for feat-002, branching from the branch the first session left checked out");
    assert.deepEqual([first.runPlan, second.runPlan], ["1", "1"], "every session runs with HARNESS_RUN_PLAN set");
    const argAfter = (flag) => first.args[first.args.indexOf(flag) + 1];
    assert.equal(argAfter("--permission-mode"), "dontAsk");
    assert.equal(argAfter("--output-format"), "stream-json");
    assert.ok(first.args.includes("--verbose"));
    const allowed = argAfter("--allowedTools").split(",");
    for (const tool of ["Read", "Edit", "Agent", "Skill", "Bash(npm run *)", "Bash(./init.sh)", "Bash(git commit *)"]) assert.ok(allowed.includes(tool), tool);
    assert.ok(!allowed.some((tool) => /git (push|branch)|gh |Bash\(\*\)/.test(tool)), allowed.join(","));
    assert.deepEqual(first.args.slice(-2), ["--max-budget-usd", "2.5"]);
    assert.deepEqual(plan.logs().map((name) => name.replace(/-\d{8}T\d{6}Z\.log$/, "")), ["feat-001", "feat-002"], "one log per session");
    assert.match(readFileSync(path.join(plan.root, lines[0].split("log ")[1]), "utf8"), /stub session for feat-001/);
    assert.equal(git(plan.root, "status", "--porcelain"), "", "the logs are ignored, so no session sees them as uncommitted");
  } finally {
    cleanup(plan.root);
  }
});

test("run-plan: stops at --max, and passes no budget flag without --budget-usd (feat-072)", () => {
  const plan = runPlanFixture({ "feat-001": ["planned"], "feat-002": ["planned"] });
  try {
    const result = run(plan.root, "run-plan", ["--max", "1"], plan.env(), RUN_PLAN_UNSET);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /^Stopped: 1 session\(s\) run, the --max you approved$/m);
    assert.match(result.stdout, /^Summary: 1 session\(s\) run: feat-001 \(exit 0\)$/m);
    assert.equal(plan.calls().length, 1);
    assert.ok(!plan.calls()[0].args.includes("--max-budget-usd"));
  } finally {
    cleanup(plan.root);
  }
});

test("run-plan: stops on a non-zero exit, a feature offered again or left active, even on the last session --max allows (feat-072)", () => {
  for (const [mode, max, line, stopped] of [
    ["fail", "5", /^feat-001: exit 3, /m, /^Stopped: the session for feat-001 exited 3: see \.harness\/logs\/run-plan\/feat-001-\S+\.log$/m],
    ["noop", "5", /^feat-001: exit 0, /m, /^Stopped: feat-001 is offered again: its session ended without finishing it \(see \.harness\/logs\/run-plan\/feat-001-\S+\.log\)$/m],
    ["noop", "1", /^feat-001: exit 0, /m, /^Stopped: feat-001 is offered again/m],
    ["active", "1", /^feat-001: exit 0, /m, /^Stopped: feat-001 — Name feat-001 is active: finish it before starting another feature \(WIP=1\)$/m],
  ]) {
    const label = `${mode} --max ${max}`;
    const plan = runPlanFixture({ "feat-001": ["planned"], "feat-002": ["planned"] });
    try {
      const result = run(plan.root, "run-plan", ["--max", max], plan.env(mode), RUN_PLAN_UNSET);
      assert.equal(result.exit, 1, `${label}: ${result.output}`);
      assert.match(result.stdout, line, label);
      assert.match(result.stdout, stopped, label);
      assert.equal(plan.calls().length, 1, `${label}: no second session`);
      assert.equal(plan.logs().length, 1, label);
    } finally {
      cleanup(plan.root);
    }
  }
});

test("run-plan: refuses bad arguments, a feature already active, a missing binary and a run inside a run-plan session; starts no session (feat-072)", () => {
  const plan = runPlanFixture({ "feat-001": ["planned"] });
  try {
    for (const [args, message] of [
      [[], /--max <n> is required.*spends tokens/],
      [["--max"], /--max <n> is required/],
      [["--max", "0"], /--max <n> is required/],
      [["--max", "two"], /--max <n> is required/],
      [["--max", "1.5"], /--max <n> is required/],
      [["--max", "1", "--budget-usd"], /--budget-usd must be a positive number/],
      [["--max", "1", "--budget-usd", "0"], /--budget-usd must be a positive number/],
      [["--max", "1", "--budget-usd", "lots"], /--budget-usd must be a positive number/],
      [["--max", "1", "--budget-usd", "Infinity"], /--budget-usd must be a positive number/],
      [["--max", "1", "--budget-usd", "0x10"], /--budget-usd must be a positive number/],
      [["--max", "1", "--max-budget-usd", "5"], /unknown argument --max-budget-usd/],
    ]) {
      const result = run(plan.root, "run-plan", args, plan.env(), RUN_PLAN_UNSET);
      assert.equal(result.exit, 1, `${args.join(" ")}: ${result.output}`);
      assert.match(result.output, message, args.join(" "));
    }
    let result = run(plan.root, "run-plan", ["--max", "1"], { ...plan.env(), HARNESS_RUN_PLAN: "1" });
    assert.equal(result.exit, 1, result.output);
    assert.match(result.output, /refused inside a run-plan session: an agent never starts run-plan/);
    result = run(plan.root, "run-plan", ["--max", "1"], { ...plan.env(), CLAUDE_BIN: "no-such-claude-binary-for-tests" }, RUN_PLAN_UNSET);
    assert.equal(result.exit, 1, result.output);
    assert.match(result.stdout, /^Stopped: cannot start no-such-claude-binary-for-tests \(ENOENT\)\. Set CLAUDE_BIN/m);
    assert.match(result.stdout, /^Summary: 0 session\(s\) run$/m, "a binary that never started is no session");
    assert.deepEqual(plan.logs(), [], "no log for a session that never started");
    write(plan.root, ".harness/state/feat-001.json", `${JSON.stringify({ state: "active", evidence: "" })}\n`);
    result = run(plan.root, "run-plan", ["--max", "1"], plan.env(), RUN_PLAN_UNSET);
    assert.equal(result.exit, 1, result.output);
    assert.match(result.stdout, /^Stopped: feat-001 — Name feat-001 is active: finish it before starting another feature \(WIP=1\)$/m);
    assert.match(result.stdout, /^Summary: 0 session\(s\) run$/m);
    assert.equal(plan.calls().length, 0, "no session started");
  } finally {
    cleanup(plan.root);
  }
});

test("run-plan: with every planned feature waiting on dependencies it stops without a session and exits 0 (feat-072)", () => {
  const plan = runPlanFixture({ "feat-001": ["blocked"], "feat-002": ["planned", ["feat-001"]] });
  try {
    const result = run(plan.root, "run-plan", ["--max", "3"], plan.env(), RUN_PLAN_UNSET);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /^Stopped: No planned feature can start: feat-002 \(needs feat-001\)$/m);
    assert.equal(plan.calls().length, 0);
  } finally {
    cleanup(plan.root);
  }
});
