import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fixture, write, run, cleanup, baseManifest, splitFeatureFixture, gitFeatureFixture, laneWorktreePathFor, cleanupLane, git, commitAll } from "./framework-check-helpers.mjs";

test("lane-new: creates a sibling worktree on lane/<id> and marks the feature active", () => {
  const root = gitFeatureFixture([{ id: "feat-001", state: "planned", dependencies: [], layers: [] }]);
  const worktreePath = laneWorktreePathFor(root, "feat-001");
  try {
    const result = run(root, "lane-new", ["feat-001"]);
    assert.equal(result.exit, 0, result.output);
    assert.ok(existsSync(worktreePath), "expected sibling worktree directory to exist");
    const shard = JSON.parse(readFileSync(path.join(worktreePath, ".harness/state/feat-001.json"), "utf8"));
    assert.equal(shard.state, "active");
  } finally {
    cleanupLane(root, worktreePath);
  }
});

test("lane-new: refuses a feature with unmet dependencies", () => {
  const root = gitFeatureFixture([
    { id: "feat-001", state: "planned", dependencies: [], layers: [] },
    { id: "feat-002", state: "planned", dependencies: ["feat-001"], layers: [] },
  ]);
  const worktreePath = laneWorktreePathFor(root, "feat-002");
  try {
    const result = run(root, "lane-new", ["feat-002"]);
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /feature feat-002 has unmet dependencies: feat-001/);
    assert.ok(!existsSync(worktreePath), "should not create a worktree for an unstartable feature");
  } finally {
    cleanupLane(root, worktreePath);
  }
});

test("lane-new: refuses a feature that is already passing", () => {
  const root = gitFeatureFixture([{ id: "feat-001", state: "passing", dependencies: [], layers: [] }]);
  try {
    const result = run(root, "lane-new", ["feat-001"]);
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /feature feat-001 is already passing/);
  } finally {
    cleanup(root);
  }
});

test("lane-new: is idempotent — a second call reports the existing lane instead of failing", () => {
  const root = gitFeatureFixture([{ id: "feat-001", state: "planned", dependencies: [], layers: [] }]);
  const worktreePath = laneWorktreePathFor(root, "feat-001");
  try {
    assert.equal(run(root, "lane-new", ["feat-001"]).exit, 0);
    const second = run(root, "lane-new", ["feat-001"]);
    assert.equal(second.exit, 0, second.output);
    assert.match(second.stdout, /Lane already exists: lane\/feat-001/);
  } finally {
    cleanupLane(root, worktreePath);
  }
});

test("lane-list: reports each lane's feature, state, and worktree path", () => {
  const root = gitFeatureFixture([{ id: "feat-001", state: "planned", dependencies: [], layers: [] }]);
  const worktreePath = laneWorktreePathFor(root, "feat-001");
  try {
    run(root, "lane-new", ["feat-001"]);
    const result = run(root, "lane-list");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /lane\/feat-001\s+feature=feat-001\s+state=active/);
  } finally {
    cleanupLane(root, worktreePath);
  }
});

test("lane-list: reports no lanes on a repo with no lane/* branches", () => {
  const root = gitFeatureFixture([{ id: "feat-001", state: "planned", dependencies: [], layers: [] }]);
  try {
    const result = run(root, "lane-list");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /No lanes found/);
  } finally {
    cleanup(root);
  }
});

test("lane-land: refuses to merge a lane whose feature is not marked passing", () => {
  const root = gitFeatureFixture([{ id: "feat-001", state: "planned", dependencies: [], layers: [] }]);
  const worktreePath = laneWorktreePathFor(root, "feat-001");
  try {
    run(root, "lane-new", ["feat-001"]);
    // Commit the lane's work while the feature is still "active", not "passing".
    spawnSync("git", ["add", "-A"], { cwd: worktreePath });
    spawnSync("git", ["commit", "-q", "-m", "wip"], { cwd: worktreePath });
    const result = run(root, "lane-land", ["feat-001"]);
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /feature feat-001 is not marked passing on lane\/feat-001/);
    assert.ok(existsSync(worktreePath), "worktree should survive a refused land");
  } finally {
    cleanupLane(root, worktreePath);
  }
});

test("lane-land: merges a passing lane, removes the worktree, and deletes the branch", () => {
  const root = gitFeatureFixture([{ id: "feat-001", state: "planned", dependencies: [], layers: [] }]);
  const worktreePath = laneWorktreePathFor(root, "feat-001");
  try {
    run(root, "lane-new", ["feat-001"]);
    write(worktreePath, ".harness/state/feat-001.json", `${JSON.stringify(
      { state: "passing", evidence: "test" },
      null,
      2,
    )}\n`);
    spawnSync("git", ["add", "-A"], { cwd: worktreePath });
    spawnSync("git", ["commit", "-q", "-m", "feat-001 passing"], { cwd: worktreePath });

    const result = run(root, "lane-land", ["feat-001"]);
    assert.equal(result.exit, 0, result.output);
    assert.ok(!existsSync(worktreePath), "worktree should be removed after landing");

    // feature_list.json is declaration-only and must never be rewritten by a
    // land — the whole point of sharding (feat-011, D-017) is that landing
    // touches only this feature's own shard.
    const declarationsUntouched = JSON.parse(readFileSync(path.join(root, "feature_list.json"), "utf8"));
    assert.ok(!("state" in declarationsUntouched.features[0]), "feature_list.json must stay declaration-only");
    const landedShard = JSON.parse(readFileSync(path.join(root, ".harness/state/feat-001.json"), "utf8"));
    assert.equal(landedShard.state, "passing");

    const branches = spawnSync("git", ["branch", "--list", "lane/feat-001"], { cwd: root, encoding: "utf8" });
    assert.equal(branches.stdout.trim(), "", "lane branch should be deleted after a successful land");
  } finally {
    cleanupLane(root, worktreePath);
  }
});

test("lane-land: refuses when the branch to merge into has uncommitted changes", () => {
  const root = gitFeatureFixture([{ id: "feat-001", state: "planned", dependencies: [], layers: [] }]);
  const worktreePath = laneWorktreePathFor(root, "feat-001");
  try {
    run(root, "lane-new", ["feat-001"]);
    write(worktreePath, ".harness/state/feat-001.json", `${JSON.stringify(
      { state: "passing", evidence: "test" },
      null,
      2,
    )}\n`);
    spawnSync("git", ["add", "-A"], { cwd: worktreePath });
    spawnSync("git", ["commit", "-q", "-m", "feat-001 passing"], { cwd: worktreePath });

    write(root, "dirty.txt", "uncommitted\n");
    const result = run(root, "lane-land", ["feat-001"]);
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /uncommitted changes/);
  } finally {
    cleanupLane(root, worktreePath);
  }
});

test("lane-drop: refuses to discard an uncommitted lane, then removes it cleanly once committed", () => {
  const root = gitFeatureFixture([{ id: "feat-001", state: "planned", dependencies: [], layers: [] }]);
  const worktreePath = laneWorktreePathFor(root, "feat-001");
  try {
    run(root, "lane-new", ["feat-001"]);
    const dirty = run(root, "lane-drop", ["feat-001"]);
    assert.equal(dirty.exit, 1);
    assert.match(dirty.stderr, /could not remove worktree/);
    assert.ok(existsSync(worktreePath), "uncommitted lane must survive a refused drop");

    spawnSync("git", ["add", "-A"], { cwd: worktreePath });
    spawnSync("git", ["commit", "-q", "-m", "wip"], { cwd: worktreePath });
    const clean = run(root, "lane-drop", ["feat-001"]);
    assert.equal(clean.exit, 0, clean.output);
    assert.ok(!existsSync(worktreePath), "worktree should be removed after a clean drop");

    const branches = spawnSync("git", ["branch", "--list", "lane/feat-001"], { cwd: root, encoding: "utf8" });
    assert.match(branches.stdout, /lane\/feat-001/, "branch should survive a drop (abandon, not delete)");
  } finally {
    cleanupLane(root, worktreePath);
  }
});

// ---- lane-suggest (feat-021) ------------------------------------------------
// Advisory only: never creates a worktree, writes no state. These tests assert
// it reports the right *set* of startable features and excludes anything
// already claimed, without exercising git worktree mechanics (lane-new's own
// tests above already cover that) — a plain `git branch` is enough to
// simulate "a lane already claims this feature".

test("lane-suggest: reports nothing to start when no feature is planned", () => {
  const root = gitFeatureFixture([{ id: "feat-001", state: "passing", dependencies: [], layers: [] }]);
  try {
    const result = run(root, "lane-suggest");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /No features are currently startable in parallel/);
  } finally {
    cleanup(root);
  }
});

test("lane-suggest: suggests a single startable feature directly instead of a parallel set", () => {
  const root = gitFeatureFixture([{ id: "feat-001", name: "Solo Feature", state: "planned", dependencies: [], layers: [] }]);
  try {
    const result = run(root, "lane-suggest");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /Only one feature is startable right now: feat-001 \(Solo Feature\)/);
    assert.match(result.stdout, /npm run lane-new -- feat-001/);
  } finally {
    cleanup(root);
  }
});

test("lane-suggest: lists every independent startable feature with dependency status and suggested commands", () => {
  const root = gitFeatureFixture([
    { id: "feat-001", name: "Already Done", state: "passing", dependencies: [], layers: [] },
    { id: "feat-002", name: "No Deps", state: "planned", dependencies: [], layers: [] },
    { id: "feat-003", name: "Satisfied Deps", state: "planned", dependencies: ["feat-001"], layers: [] },
  ]);
  try {
    const result = run(root, "lane-suggest");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /2 feature\(s\) are startable right now and independent of each other/);
    assert.match(result.stdout, /feat-002: No Deps \(no dependencies\)/);
    assert.match(result.stdout, /feat-003: Satisfied Deps \(depends on: feat-001 \[passing\]\)/);
    assert.match(result.stdout, /npm run lane-new -- feat-002/);
    assert.match(result.stdout, /npm run lane-new -- feat-003/);
    assert.doesNotMatch(result.stdout, /feat-001:/);
  } finally {
    cleanup(root);
  }
});

test("lane-suggest: excludes a planned feature with unmet dependencies", () => {
  const root = gitFeatureFixture([
    { id: "feat-001", name: "Not Done Yet", state: "planned", dependencies: [], layers: [] },
    { id: "feat-002", name: "No Deps", state: "planned", dependencies: [], layers: [] },
    { id: "feat-003", name: "Blocked On 001", state: "planned", dependencies: ["feat-001"], layers: [] },
  ]);
  try {
    const result = run(root, "lane-suggest");
    assert.equal(result.exit, 0, result.output);
    // feat-001 and feat-002 are both startable (two candidates); feat-003 is not.
    assert.match(result.stdout, /2 feature\(s\) are startable/);
    assert.doesNotMatch(result.stdout, /feat-003:/);
  } finally {
    cleanup(root);
  }
});

test("lane-suggest: excludes active and blocked features", () => {
  const root = gitFeatureFixture([
    { id: "feat-001", name: "In Progress", state: "active", dependencies: [], layers: [] },
    { id: "feat-002", name: "Blocked", state: "blocked", dependencies: [], layers: [] },
    { id: "feat-003", name: "Startable", state: "planned", dependencies: [], layers: [] },
  ]);
  try {
    const result = run(root, "lane-suggest");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /Only one feature is startable right now: feat-003/);
  } finally {
    cleanup(root);
  }
});

test("lane-suggest: excludes a feature already claimed by an existing lane/* branch", () => {
  const root = gitFeatureFixture([
    { id: "feat-001", name: "Already Claimed", state: "planned", dependencies: [], layers: [] },
    { id: "feat-002", name: "Still Open", state: "planned", dependencies: [], layers: [] },
  ]);
  try {
    spawnSync("git", ["branch", "lane/feat-001"], { cwd: root });
    const result = run(root, "lane-suggest");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /Only one feature is startable right now: feat-002/);
  } finally {
    cleanup(root);
  }
});

// ---- Lane-aware WIP=1 (ensureLaneWipContract, via arch:wip-contract) ------

function laneBranchFixture(branch, features) {
  const root = splitFeatureFixture(features);
  spawnSync("git", ["init", "-q"], { cwd: root });
  spawnSync("git", ["checkout", "-q", "-b", branch], { cwd: root });
  return root;
}

test("lane WIP: passes on a lane branch when the active feature matches the lane's id", () => {
  const root = laneBranchFixture("lane/feat-002", [
    { id: "feat-001", state: "passing", dependencies: [] },
    { id: "feat-002", state: "active", dependencies: ["feat-001"] },
  ]);
  try {
    const result = run(root, "arch:wip-contract");
    assert.equal(result.exit, 0, result.output);
  } finally {
    cleanup(root);
  }
});

test("lane WIP: fails on a lane branch when the active feature does not match the lane's id", () => {
  const root = laneBranchFixture("lane/feat-002", [
    { id: "feat-001", state: "active", dependencies: [] },
    { id: "feat-002", state: "planned", dependencies: [] },
  ]);
  try {
    const result = run(root, "arch:wip-contract");
    assert.equal(result.exit, 1);
    assert.match(
      result.stderr,
      /lane branch lane\/feat-002 owns feature feat-002, but feature_list\.json marks feat-001 active/,
    );
  } finally {
    cleanup(root);
  }
});

test("lane WIP: passes on a non-lane branch regardless of which feature is active (unchanged behavior)", () => {
  const root = laneBranchFixture("master", [{ id: "feat-001", state: "active", dependencies: [] }]);
  try {
    const result = run(root, "arch:wip-contract");
    assert.equal(result.exit, 0, result.output);
  } finally {
    cleanup(root);
  }
});

// ---- feat-057 (D-067): lanes get their own ports and environment ---------------

function laneEnv(worktreePath) {
  return Object.fromEntries(
    readFileSync(path.join(worktreePath, ".env.lane"), "utf8")
      .split(/\r?\n/)
      .filter((line) => line && !line.startsWith("#"))
      .map((line) => line.split("=")),
  );
}

function laneRegistryOf(root) {
  const commonDir = path.resolve(root, git(root, "rev-parse", "--git-common-dir"));
  const file = path.join(commonDir, "harness-lane-ports.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
}

function twoFeatureLaneFixture() {
  return gitFeatureFixture([
    { id: "feat-001", state: "planned", dependencies: [], layers: [] },
    { id: "feat-002", state: "planned", dependencies: [], layers: [] },
    { id: "feat-003", state: "planned", dependencies: [], layers: [] },
  ]);
}

test("lane-new: two lanes get non-overlapping port blocks from 4100 and a .env.lane git ignores (feat-057)", () => {
  const root = twoFeatureLaneFixture();
  const one = laneWorktreePathFor(root, "feat-001");
  const two = laneWorktreePathFor(root, "feat-002");
  try {
    let result = run(root, "lane-new", ["feat-001"]);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /Ports: 4100-4109/);
    result = run(root, "lane-new", ["feat-002"]);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /Ports: 4110-4119/);
    assert.deepEqual(laneEnv(one), { HARNESS_LANE: "feat-001", HARNESS_PORT_BASE: "4100", HARNESS_DB_SUFFIX: "_feat_001" });
    assert.equal(laneEnv(two).HARNESS_PORT_BASE, "4110");
    assert.deepEqual(laneRegistryOf(root), { "feat-001": 4100, "feat-002": 4110 });
    // Ignored in the lane through info/exclude, not tracked, and .gitignore untouched.
    assert.equal(spawnSync("git", ["check-ignore", "-q", ".env.lane"], { cwd: one }).status, 0);
    assert.doesNotMatch(git(one, "status", "--porcelain"), /\.env\.lane/);
    assert.ok(!existsSync(path.join(root, ".gitignore")));

    result = run(root, "lane-list");
    assert.match(result.output, /lane\/feat-001 .*ports=4100-4109/);
    assert.match(result.output, /lane\/feat-002 .*ports=4110-4119/);
  } finally {
    cleanupLane(root, one, two);
  }
});

test("lane-new: lanePortBase in the manifest moves the first block; an invalid one fails manifest validation (feat-057)", () => {
  const root = twoFeatureLaneFixture();
  const one = laneWorktreePathFor(root, "feat-001");
  try {
    write(root, ".harness/manifest.json", JSON.stringify({ lanePortBase: 5200 }));
    commitAll(root, "manifest");
    const result = run(root, "lane-new", ["feat-001"]);
    assert.equal(result.exit, 0, result.output);
    assert.equal(laneEnv(one).HARNESS_PORT_BASE, "5200");
  } finally {
    cleanupLane(root, one);
  }
  const bad = fixture();
  try {
    for (const value of [80, 65530, "4100", 4100.5]) {
      write(bad, ".harness/manifest.json", JSON.stringify(baseManifest({ lanePortBase: value })));
      const result = run(bad, "manifest");
      assert.equal(result.exit, 1, `lanePortBase ${JSON.stringify(value)}`);
      assert.match(result.output, /lanePortBase must be an integer from 1024 to 65526/);
    }
  } finally {
    cleanup(bad);
  }
});

test("lane-new: copies an ignored .env, refuses an unignored one with a reason, creates none when absent (feat-057)", () => {
  const root = twoFeatureLaneFixture();
  const one = laneWorktreePathFor(root, "feat-001");
  const two = laneWorktreePathFor(root, "feat-002");
  const three = laneWorktreePathFor(root, "feat-003");
  try {
    let result = run(root, "lane-new", ["feat-001"]);
    assert.equal(result.exit, 0, result.output);
    assert.ok(!existsSync(path.join(one, ".env")), "no .env in main, none in the lane");

    write(root, ".env", "SECRET=1\n");
    result = run(root, "lane-new", ["feat-002"]);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /\.env was not copied into the lane — git does not ignore it here/);
    assert.ok(!existsSync(path.join(two, ".env")));

    write(root, ".gitignore", ".env\n");
    commitAll(root, "ignore .env");
    result = run(root, "lane-new", ["feat-003"]);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /Copied \.env from the main checkout/);
    assert.equal(readFileSync(path.join(three, ".env"), "utf8"), "SECRET=1\n");
    assert.doesNotMatch(git(three, "status", "--porcelain"), /\.env/);
  } finally {
    cleanupLane(root, one, two, three);
  }
});

test("lane-drop and lane-land release a block for reuse; a hand-deleted branch's block is reclaimed (feat-057)", () => {
  const root = twoFeatureLaneFixture();
  const one = laneWorktreePathFor(root, "feat-001");
  const two = laneWorktreePathFor(root, "feat-002");
  const three = laneWorktreePathFor(root, "feat-003");
  try {
    run(root, "lane-new", ["feat-001"]);
    run(root, "lane-new", ["feat-002"]);
    commitAll(one, "lane state"); // lane-drop refuses a worktree with uncommitted changes
    let result = run(root, "lane-drop", ["feat-001"]);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /Released lane ports 4100-4109/);
    assert.deepEqual(laneRegistryOf(root), { "feat-002": 4110 });

    // lane-land: commit a passing shard in feat-002's lane, then land it.
    write(two, ".harness/state/feat-002.json", `${JSON.stringify({ state: "passing", evidence: "" }, null, 2)}\n`);
    commitAll(two, "feat-002 passing");
    result = run(root, "lane-land", ["feat-002"]);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /Released lane ports 4110-4119/);
    assert.deepEqual(laneRegistryOf(root), {});

    // A lane whose branch was deleted by hand: its block is reclaimed by the next lane-new.
    git(root, "branch", "-D", "lane/feat-001");
    run(root, "lane-new", ["feat-003"]);
    git(root, "worktree", "remove", "--force", three);
    git(root, "branch", "-D", "lane/feat-003");
    assert.deepEqual(laneRegistryOf(root), { "feat-003": 4100 });
    result = run(root, "lane-new", ["feat-001"]);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.output, /Ports: 4100-4109/);
    assert.deepEqual(laneRegistryOf(root), { "feat-001": 4100 });
  } finally {
    cleanupLane(root, one, two, three);
  }
});

test("lanes: a harness in a subdirectory of the repository gets its lane state there, and lands (#105)", () => {
  const outer = fixture();
  const app = path.join(outer, "app");
  write(app, "feature_list.json", `${JSON.stringify({ features: [{ id: "feat-001", dependencies: [], layers: [] }] }, null, 2)}\n`);
  write(app, ".harness/state/feat-001.json", `${JSON.stringify({ state: "planned", evidence: "" }, null, 2)}\n`);
  for (const args of [["init", "-q"], ["config", "user.name", "Test"], ["config", "user.email", "test@example.com"], ["add", "-A"], ["commit", "-qm", "init"]]) {
    spawnSync("git", args, { cwd: outer });
  }
  const worktreePath = laneWorktreePathFor(outer, "feat-001");
  try {
    const created = run(app, "lane-new", ["feat-001"]);
    assert.equal(created.exit, 0, created.output);
    const laneApp = path.join(worktreePath, "app");
    assert.equal(JSON.parse(readFileSync(path.join(laneApp, ".harness/state/feat-001.json"), "utf8")).state, "active");
    assert.ok(existsSync(path.join(laneApp, ".env.lane")), ".env.lane sits next to the lane's harness");
    assert.ok(!existsSync(path.join(worktreePath, ".harness")), "nothing written at the worktree root");

    write(laneApp, ".harness/state/feat-001.json", `${JSON.stringify({ state: "passing", evidence: "test" }, null, 2)}\n`);
    spawnSync("git", ["add", "-A"], { cwd: worktreePath });
    spawnSync("git", ["commit", "-q", "-m", "feat-001 passing"], { cwd: worktreePath });
    assert.match(run(app, "lane-list").stdout, /lane\/feat-001\s+feature=feat-001\s+state=passing/);
    const landed = run(app, "lane-land", ["feat-001"]);
    assert.equal(landed.exit, 0, landed.output);
    assert.equal(JSON.parse(readFileSync(path.join(app, ".harness/state/feat-001.json"), "utf8")).state, "passing");
  } finally {
    cleanupLane(outer, worktreePath);
  }
});

test("lane-new: refuses while another feature is active in HEAD; marks the lane's feature active even if only this checkout had (#108)", () => {
  const root = gitFeatureFixture([
    { id: "feat-001", state: "active", dependencies: [], layers: [] },
    { id: "feat-002", state: "planned", dependencies: [], layers: [] },
  ]);
  const lane2 = laneWorktreePathFor(root, "feat-002");
  try {
    const refused = run(root, "lane-new", ["feat-002"]);
    assert.equal(refused.exit, 1, refused.output);
    assert.match(refused.stderr, /feat-001 is active in HEAD's committed state/);
    assert.ok(!existsSync(lane2), "no lane created");
  } finally {
    cleanupLane(root, lane2);
  }

  const uncommitted = gitFeatureFixture([{ id: "feat-001", state: "planned", dependencies: [], layers: [] }]);
  const lane1 = laneWorktreePathFor(uncommitted, "feat-001");
  write(uncommitted, ".harness/state/feat-001.json", `${JSON.stringify({ state: "active", evidence: "" }, null, 2)}\n`);
  try {
    const created = run(uncommitted, "lane-new", ["feat-001"]);
    assert.equal(created.exit, 0, created.output);
    assert.equal(JSON.parse(readFileSync(path.join(lane1, ".harness/state/feat-001.json"), "utf8")).state, "active");
  } finally {
    cleanupLane(uncommitted, lane1);
  }
});

test("lanes: an unreadable port registry warns; a worktree that cannot be removed keeps its ports (#123)", () => {
  const root = gitFeatureFixture([{ id: "feat-001", state: "planned", dependencies: [], layers: [] }]);
  const worktreePath = laneWorktreePathFor(root, "feat-001");
  try {
    const commonDir = path.resolve(root, git(root, "rev-parse", "--git-common-dir"));
    writeFileSync(path.join(commonDir, "harness-lane-ports.json"), '{ "feat-9": 41');
    const created = run(root, "lane-new", ["feat-001"]);
    assert.equal(created.exit, 0, created.output);
    assert.match(created.stdout, /\[WARN\] .*harness-lane-ports\.json is not a valid lane port registry/);
    assert.ok(!existsSync(path.join(commonDir, "harness-lane-ports.json.lock")), "the lock is released");

    write(worktreePath, ".harness/state/feat-001.json", `${JSON.stringify({ state: "passing", evidence: "test" }, null, 2)}\n`);
    spawnSync("git", ["add", "-A"], { cwd: worktreePath });
    spawnSync("git", ["commit", "-q", "-m", "feat-001 passing"], { cwd: worktreePath });
    write(worktreePath, "scratch.txt", "untracked work keeps git worktree remove from removing it\n");
    const landed = run(root, "lane-land", ["feat-001"]);
    assert.equal(landed.exit, 0, landed.output);
    assert.match(landed.stdout, /its ports stay reserved/);
    assert.ok(Number.isInteger(laneRegistryOf(root)["feat-001"]), "the block is still held");
  } finally {
    cleanupLane(root, worktreePath);
  }
});
