import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { RUNNER, fixture, write, run, cleanup, splitFeatureFixture, featureListFixture, NODE, gitFeatureFixture, verifyReviewed, evidenceFeature, writeDeclarations, ran } from "./framework-check-helpers.mjs";

test("WIP=1: passes with zero active features", () => {
  const root = featureListFixture([{ id: "feat-001", state: "planned", dependencies: [] }]);
  try {
    const result = run(root, "arch:wip-contract");
    assert.equal(result.exit, 0, result.output);
  } finally {
    cleanup(root);
  }
});

test("WIP=1: passes with exactly one active feature whose dependencies are all passing", () => {
  const root = featureListFixture([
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

test("WIP=1: rejects two simultaneously active features", () => {
  const root = featureListFixture([
    { id: "feat-001", state: "active", dependencies: [] },
    { id: "feat-002", state: "active", dependencies: [] },
  ]);
  try {
    const result = run(root, "arch:wip-contract");
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /WIP=1 violated: found 2 active features/);
  } finally {
    cleanup(root);
  }
});

test("WIP=1: rejects an active feature whose dependency has not reached passing", () => {
  const root = featureListFixture([
    { id: "feat-001", state: "planned", dependencies: [] },
    { id: "feat-002", state: "active", dependencies: ["feat-001"] },
  ]);
  try {
    const result = run(root, "arch:wip-contract");
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /active feature feat-002 has unmet dependencies: feat-001/);
  } finally {
    cleanup(root);
  }
});

test("WIP=1: rejects a duplicate feature id", () => {
  const root = featureListFixture([
    { id: "feat-001", state: "planned", dependencies: [] },
    { id: "feat-001", state: "planned", dependencies: [] },
  ]);
  try {
    const result = run(root, "arch:wip-contract");
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /duplicate feature id feat-001/);
  } finally {
    cleanup(root);
  }
});

test("WIP=1: rejects a dependency that references a feature id that does not exist", () => {
  const root = featureListFixture([{ id: "feat-001", state: "planned", dependencies: ["feat-999"] }]);
  try {
    const result = run(root, "arch:wip-contract");
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /feature feat-001 depends on missing feature feat-999/);
  } finally {
    cleanup(root);
  }
});

// ---- Sharded feature state shape (feat-011, D-017, mode: "typecheck") ----

test("typecheck: passes a declaration-only feature_list.json with no shard", () => {
  const root = fixture();
  write(root, "feature_list.json", `${JSON.stringify(
    { features: [{ id: "feat-001", name: "One", behavior: "b", verification: "v", dependencies: [], layers: [{ label: "L", cmd: "true", repair: "r" }] }] },
    null,
    2,
  )}\n`);
  try {
    const result = run(root, "typecheck");
    assert.equal(result.exit, 0, result.output);
  } finally {
    cleanup(root);
  }
});

test("typecheck: fails when feature_list.json still declares inline state", () => {
  const root = fixture();
  write(root, "feature_list.json", `${JSON.stringify(
    {
      features: [
        {
          id: "feat-001",
          name: "One",
          behavior: "b",
          verification: "v",
          dependencies: [],
          state: "active",
          layers: [{ label: "L", cmd: "true", repair: "r" }],
        },
      ],
    },
    null,
    2,
  )}\n`);
  try {
    const result = run(root, "typecheck");
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /feature feat-001 declares mutable state in feature_list\.json/);
    assert.match(result.stderr, /migrate-feature-state/);
  } finally {
    cleanup(root);
  }
});

test("typecheck: passes a valid shard that matches a declared feature", () => {
  const root = splitFeatureFixture([
    { id: "feat-001", name: "One", behavior: "b", verification: "v", dependencies: [], layers: [{ label: "L", cmd: "true", repair: "r" }], state: "passing", evidence: "All verification layers passed via scripts/verify-feature.sh" },
  ]);
  try {
    const result = run(root, "typecheck");
    assert.equal(result.exit, 0, result.output);
  } finally {
    cleanup(root);
  }
});

test("typecheck: fails on a shard with no matching declared feature (stray shard)", () => {
  const root = splitFeatureFixture([
    { id: "feat-001", name: "One", behavior: "b", verification: "v", dependencies: [], layers: [{ label: "L", cmd: "true", repair: "r" }] },
  ]);
  write(root, ".harness/state/feat-999.json", `${JSON.stringify({ state: "passing", evidence: "" }, null, 2)}\n`);
  try {
    const result = run(root, "typecheck");
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /\.harness\/state\/feat-999\.json does not correspond to any feature declared/);
  } finally {
    cleanup(root);
  }
});

test("typecheck: fails on a shard with an invalid state value", () => {
  const root = splitFeatureFixture([
    { id: "feat-001", name: "One", behavior: "b", verification: "v", dependencies: [], layers: [{ label: "L", cmd: "true", repair: "r" }] },
  ]);
  write(root, ".harness/state/feat-001.json", `${JSON.stringify({ state: "done", evidence: "" }, null, 2)}\n`);
  try {
    const result = run(root, "typecheck");
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /\.harness\/state\/feat-001\.json has invalid state done/);
  } finally {
    cleanup(root);
  }
});

test("typecheck: warns when a passing feature's label, cmd or required changed after it was verified, not its repair hint (feat-030)", () => {
  const root = fixture();
  const layer = { label: "L", cmd: `${NODE} -e "process.exit(0)"`, repair: "r" };
  writeDeclarations(root, [evidenceFeature({ layers: [layer] })]);
  try {
    assert.equal(verifyReviewed(root, ["feat-001"]).exit, 0);
    const fresh = run(root, "typecheck");
    assert.equal(fresh.exit, 0, fresh.output);
    assert.doesNotMatch(fresh.output, /\[WARN\]/);

    writeDeclarations(root, [evidenceFeature({ layers: [{ ...layer, repair: "a different hint" }] })]);
    assert.doesNotMatch(run(root, "typecheck").output, /\[WARN\]/, "repair text is not a check");

    for (const changed of [{ ...layer, cmd: `${NODE} -e "process.exit(0) // changed"` }, { ...layer, label: "Renamed" }, { ...layer, required: false }]) {
      writeDeclarations(root, [evidenceFeature({ layers: [changed] })]);
      const stale = run(root, "typecheck");
      assert.equal(stale.exit, 0, "stale evidence warns, it does not fail the layer");
      assert.match(stale.output, /\[WARN\] feat-001 is passing, but its verification layers changed after it was verified/);
    }
  } finally {
    cleanup(root);
  }
});

test("typecheck: a readme opt-out must be a non-empty reason (feat-051)", () => {
  for (const readme of ["", "  ", true]) {
    const root = featureListFixture([evidenceFeature({ readme })]);
    try {
      const result = run(root, "typecheck");
      assert.equal(result.exit, 1, `${JSON.stringify(readme)}: ${result.output}`);
      assert.match(result.stderr, /readme must be a non-empty reason why README\.md needs no change/);
    } finally {
      cleanup(root);
    }
  }
});

test("typecheck: evidence recorded before feat-030 (no checksHash) is never reported stale", () => {
  const root = featureListFixture([
    evidenceFeature({ state: "passing", evidence: JSON.stringify({ summary: "All verification layers passed via node scripts/framework-check.mjs verify-feature", commit: "abc1234", dirty: true, layers: [] }) }),
    evidenceFeature({ id: "feat-002", state: "passing", evidence: "All verification layers passed via scripts/verify-feature.sh at 2026-01-01" }),
  ]);
  try {
    const result = run(root, "typecheck");
    assert.equal(result.exit, 0, result.output);
    assert.doesNotMatch(result.output, /\[WARN\]/);
  } finally {
    cleanup(root);
  }
});

test("typecheck: malformed captures fail; declaring captures changes the checks hash only where declared (feat-044)", () => {
  for (const captures of [[], [""], "shots/*.png"]) {
    const root = featureListFixture([evidenceFeature({ layers: [{ label: "L", cmd: "true", repair: "r", captures }] })]);
    try {
      const result = run(root, "typecheck");
      assert.equal(result.exit, 1, `${JSON.stringify(captures)}: ${result.output}`);
      assert.match(result.stderr, /captures must be a non-empty list of globs/);
    } finally {
      cleanup(root);
    }
  }
  const root = gitFeatureFixture([evidenceFeature({ state: "active" })]);
  try {
    assert.equal(verifyReviewed(root, ["feat-001"]).exit, 0);
    assert.doesNotMatch(run(root, "typecheck").output, /\[WARN\]/, "a layer without captures keeps its hash");
    const declarations = JSON.parse(readFileSync(path.join(root, "feature_list.json"), "utf8"));
    declarations.features[0].layers[0].captures = ["shots/*.png"];
    writeDeclarations(root, declarations.features);
    assert.match(run(root, "typecheck").output, /\[WARN\] feat-001 is passing, but its verification layers changed/);
  } finally {
    cleanup(root);
  }
});

// ---- feat-049 (D-056): a passing state needs gate evidence -----------------

// Default timestamp: after the fixtures' trail (2026-11-10), as for any pass since trails existed.
function gateEvidence({ commit = "abc1234", bound = true, timestamp = "2026-11-12T00:00:00.000Z", checksHash = "1111222233334444" } = {}) {
  return JSON.stringify({ summary: "All verification layers passed via node scripts/framework-check.mjs verify-feature", timestamp, commit, dirty: !bound, bound, checksHash, layers: [{ label: "L", result: "PASS" }] });
}

function writeTrail(root, { feature, commit = "abc1234", checksHash = "1111222233334444", at = "2026-11-10T00:00:01.000Z" }) {
  write(root, `.harness/trails/${at.replace(/[:.]/g, "-")}-verify-feature-${feature}.json`, `${JSON.stringify({ kind: "verify-feature", recorded_at: at, feature, commit, checksHash }, null, 2)}\n`);
}

test("typecheck: accepts passing features whose evidence came from the gate, in every format it has written (feat-049)", () => {
  const root = featureListFixture([
    evidenceFeature({ id: "feat-001", state: "passing", evidence: gateEvidence() }),
    evidenceFeature({ id: "feat-002", state: "passing", evidence: gateEvidence({ bound: false }) }),
    evidenceFeature({ id: "feat-003", state: "passing", evidence: gateEvidence({ commit: "0ld0000", timestamp: "2026-11-01T00:00:00.000Z" }) }),
    evidenceFeature({ id: "feat-004", state: "passing", evidence: "All verification layers passed via scripts/verify-feature.sh at 2026-08-17" }),
    evidenceFeature({ id: "feat-005", state: "passing", evidence: JSON.stringify({ summary: "All verification layers passed via node scripts/framework-check.mjs verify-feature", commit: "abc1234", layers: [] }) }),
    evidenceFeature({ id: "feat-006", state: "planned" }),
  ]);
  writeTrail(root, { feature: "feat-001" });
  try {
    const result = run(root, "typecheck");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /Every passing feature carries evidence from verify-feature \(5\)/);
  } finally {
    cleanup(root);
  }
});

test("typecheck: fails a hand-marked passing feature and bound evidence without its trail (feat-049)", () => {
  const root = featureListFixture([
    evidenceFeature({ id: "feat-001", state: "passing", evidence: "" }),
    evidenceFeature({ id: "feat-002", state: "passing", evidence: "Implemented and tested; all checks green" }),
    evidenceFeature({ id: "feat-003", state: "passing", evidence: JSON.stringify({ summary: "done", commit: "abc1234" }) }),
    evidenceFeature({ id: "feat-004", state: "passing", evidence: gateEvidence() }),
    evidenceFeature({ id: "feat-005", state: "passing", evidence: gateEvidence({ commit: "fffffff" }) }),
  ]);
  writeTrail(root, { feature: "feat-005", commit: "abc1234" });
  try {
    const result = run(root, "typecheck");
    assert.equal(result.exit, 1, result.output);
    for (const id of ["feat-001", "feat-002", "feat-003"]) {
      assert.match(result.stderr, new RegExp(`${id} is passing, but its evidence was not written by verify-feature`));
    }
    assert.match(result.stderr, /feat-004 is passing, but its evidence names commit abc1234, but no verify-feature trail/);
    assert.match(result.stderr, /feat-005 is passing, but its evidence names commit fffffff, but no verify-feature trail/);
    assert.match(result.stderr, /run node scripts\/framework-check\.mjs verify-feature feat-001 \(npm run verify-feature -- feat-001\)/);
  } finally {
    cleanup(root);
  }
});

// ---- migrate-feature-state -------------------------------------------------

test("migrate-feature-state: moves inline state/evidence into shards and strips them from feature_list.json", () => {
  const root = fixture();
  write(root, "feature_list.json", `${JSON.stringify(
    {
      features: [
        { id: "feat-001", name: "One", behavior: "b", verification: "v", dependencies: [], state: "passing", evidence: "All verification layers passed via scripts/verify-feature.sh", layers: [{ label: "L", cmd: "true", repair: "r" }] },
        { id: "feat-002", name: "Two", behavior: "b", verification: "v", dependencies: [], status: "not_started", layers: [{ label: "L", cmd: "true", repair: "r" }] },
      ],
    },
    null,
    2,
  )}\n`);
  try {
    const result = run(root, "migrate-feature-state");
    assert.equal(result.exit, 0, result.output);

    const declarations = JSON.parse(readFileSync(path.join(root, "feature_list.json"), "utf8"));
    for (const feature of declarations.features) {
      assert.ok(!("state" in feature) && !("status" in feature) && !("evidence" in feature), `${feature.id} must have no inline mutable fields after migration`);
    }

    const shard1 = JSON.parse(readFileSync(path.join(root, ".harness/state/feat-001.json"), "utf8"));
    assert.equal(shard1.state, "passing");
    assert.equal(shard1.evidence, "All verification layers passed via scripts/verify-feature.sh");
    const shard2 = JSON.parse(readFileSync(path.join(root, ".harness/state/feat-002.json"), "utf8"));
    assert.equal(shard2.state, "planned");

    const typecheck = run(root, "typecheck");
    assert.equal(typecheck.exit, 0, typecheck.output);
  } finally {
    cleanup(root);
  }
});

test("migrate-feature-state: is idempotent and does not clobber an existing shard", () => {
  const root = splitFeatureFixture([
    { id: "feat-001", name: "One", behavior: "b", verification: "v", dependencies: [], layers: [], state: "active", evidence: "current" },
  ]);
  // Simulate a legacy repo where feature_list.json still has stale inline
  // fields alongside an already-migrated (and more current) shard.
  const declarations = JSON.parse(readFileSync(path.join(root, "feature_list.json"), "utf8"));
  declarations.features[0].state = "planned";
  writeFileSync(path.join(root, "feature_list.json"), `${JSON.stringify(declarations, null, 2)}\n`);
  try {
    const result = run(root, "migrate-feature-state");
    assert.equal(result.exit, 0, result.output);
    const shard = JSON.parse(readFileSync(path.join(root, ".harness/state/feat-001.json"), "utf8"));
    assert.equal(shard.state, "active", "existing shard must win over stale inline data");

    const second = run(root, "migrate-feature-state");
    assert.equal(second.exit, 0, second.output);
    assert.match(second.stdout, /Nothing to migrate/);
  } finally {
    cleanup(root);
  }
});

// ---- add-feature (dogfooding feedback Tier 1 item 2) ----------------------

test("add-feature: appends a declaration-only stub with no inline state", () => {
  const root = fixture();
  write(root, "feature_list.json", `${JSON.stringify(
    { features: [{ id: "feat-001", name: "One", behavior: "b", verification: "v", dependencies: [], layers: [{ label: "L", cmd: "true", repair: "r" }] }] },
    null,
    2,
  )}\n`);
  try {
    const result = run(root, "add-feature", ["feat-002", "Some", "New", "Feature"]);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /Added feat-002 to feature_list\.json/);

    const data = JSON.parse(readFileSync(path.join(root, "feature_list.json"), "utf8"));
    assert.equal(data.features.length, 2);
    const added = data.features[1];
    assert.equal(added.id, "feat-002");
    assert.equal(added.name, "Some New Feature", "multi-word name is rejoined from separate argv entries");
    assert.deepEqual(added.dependencies, []);
    assert.equal(added.layers.length, 3);
    assert.ok(!("state" in added) && !("evidence" in added), "stub must be declaration-only (feat-011 schema)");

    // The gate must accept the generated shape as-is.
    const typecheck = run(root, "typecheck");
    assert.equal(typecheck.exit, 0, typecheck.output);
  } finally {
    cleanup(root);
  }
});

test("add-feature: refuses a duplicate feature id", () => {
  const root = fixture();
  write(root, "feature_list.json", `${JSON.stringify(
    { features: [{ id: "feat-001", name: "One", behavior: "b", verification: "v", dependencies: [], layers: [] }] },
    null,
    2,
  )}\n`);
  try {
    const result = run(root, "add-feature", ["feat-001", "Duplicate"]);
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /feature feat-001 already exists/);
  } finally {
    cleanup(root);
  }
});

test("add-feature: accepts configured behavior, verification, dependencies, and extra layers", () => {
  const root = fixture();
  write(root, "feature_list.json", `${JSON.stringify(
    { features: [{ id: "feat-001", name: "One", behavior: "b", verification: "v", dependencies: [], layers: [{ label: "L", cmd: "true", repair: "r" }] }] },
    null,
    2,
  )}\n`);
  write(root, ".harness/manifest.json", JSON.stringify({ featureIdPattern: "^feat-\\d{3}$" }));
  try {
    const result = run(root, "add-feature", [
      "feat-002",
      "Configured",
      "Feature",
      "--behavior",
      "Describe this behavior",
      "--verification",
      "Run all checks",
      "--depends",
      "feat-001",
      "--layer",
      "Multi-repo verification=npm run verify-all",
    ]);
    assert.equal(result.exit, 0, result.output);
    const added = JSON.parse(readFileSync(path.join(root, "feature_list.json"), "utf8")).features[1];
    assert.equal(added.name, "Configured Feature");
    assert.equal(added.behavior, "Describe this behavior");
    assert.equal(added.verification, "Run all checks");
    assert.deepEqual(added.dependencies, ["feat-001"]);
    assert.equal(added.layers.length, 4);
    assert.deepEqual(added.layers[3], {
      label: "Multi-repo verification",
      cmd: "npm run verify-all",
      repair: "Fix Multi-repo verification failures and rerun the layer command.",
    });
  } finally {
    cleanup(root);
  }
});

test("add-feature: enforces an optional manifest feature ID pattern", () => {
  const root = fixture();
  write(root, "feature_list.json", '{"features":[]}\n');
  write(root, ".harness/manifest.json", JSON.stringify({ featureIdPattern: "^feat-\\d{3}$" }));
  try {
    const result = run(root, "add-feature", ["polish-portfolio", "Bad Id"]);
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /does not match manifest featureIdPattern/);
    assert.deepEqual(JSON.parse(readFileSync(path.join(root, "feature_list.json"), "utf8")).features, []);
  } finally {
    cleanup(root);
  }
});

test("add-feature: accepts IDs when the manifest does not define a pattern", () => {
  const root = fixture();
  write(root, "feature_list.json", '{"features":[]}\n');
  try {
    const result = run(root, "add-feature", ["polish-portfolio", "Flexible ID"]);
    assert.equal(result.exit, 0, result.output);
    assert.equal(JSON.parse(readFileSync(path.join(root, "feature_list.json"), "utf8")).features[0].id, "polish-portfolio");
  } finally {
    cleanup(root);
  }
});

test("activate: writes active state when dependencies pass", () => {
  const root = featureListFixture([
    { id: "feat-001", state: "passing", dependencies: [] },
    { id: "feat-002", state: "planned", dependencies: ["feat-001"], clarifications: "none" },
  ]);
  try {
    const result = run(root, "activate", ["feat-002"]);
    assert.equal(result.exit, 0, result.output);
    assert.deepEqual(JSON.parse(readFileSync(path.join(root, ".harness/state/feat-002.json"), "utf8")), {
      state: "active",
      evidence: "",
      clarifications: "none",
    });
  } finally {
    cleanup(root);
  }
});

test("activate: refuses a second active feature without writing its shard", () => {
  const root = featureListFixture([
    { id: "feat-001", state: "active", dependencies: [] },
    { id: "feat-002", state: "planned", dependencies: [] },
  ]);
  try {
    const result = run(root, "activate", ["feat-002"]);
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /feat-001 is already active/);
    assert.equal(
      JSON.parse(readFileSync(path.join(root, ".harness/state/feat-002.json"), "utf8")).state,
      "planned",
    );
  } finally {
    cleanup(root);
  }
});

test("activate: refuses dependencies that are not passing", () => {
  const root = featureListFixture([
    { id: "feat-001", state: "planned", dependencies: [] },
    { id: "feat-002", state: "planned", dependencies: ["feat-001"] },
  ]);
  try {
    const result = run(root, "activate", ["feat-002"]);
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /unmet dependencies: feat-001/);
    assert.equal(
      JSON.parse(readFileSync(path.join(root, ".harness/state/feat-002.json"), "utf8")).state,
      "planned",
    );
  } finally {
    cleanup(root);
  }
});

// ---- feat-054 (D-064): clarify a feature before activating it -------------

function clarifyFixture(extra = {}) {
  return featureListFixture([
    {
      id: "feat-001",
      name: "Export",
      behavior: "The export command writes a CSV file of every invoice. It handles errors properly, etc. Archived customers receive a reminder email.",
      verification: "Manual check that the export looks right.",
      dependencies: [],
      layers: [{ label: "Layer 1", cmd: "node -e 0", repair: "rerun" }],
      state: "planned",
      ...extra,
    },
  ]);
}

test("clarify: prints the checklist and flags vague words, an unnamed check and an uncovered sentence (feat-054)", () => {
  const root = clarifyFixture();
  try {
    const result = run(root, "clarify", ["feat-001"]);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /=== Clarify feat-001 — Export \(planned\) ===/);
    assert.match(result.stdout, /1\. Which terms does the behavior use without defining them/);
    assert.match(result.stdout, /5\. Is every sentence of the behavior checked/);
    assert.match(result.stdout, /vague wording in behavior: "properly"/);
    assert.match(result.stdout, /vague wording in behavior: "etc"/);
    assert.match(result.stdout, /verification names no test or command/);
    assert.match(result.stdout, /no counterpart in the verification: "Archived customers receive a reminder email\."/);
    assert.match(result.stdout, /Recorded: nothing yet/);
    assert.match(result.stdout, /clarify -- feat-001 --record <answers\.json>/);
  } finally {
    cleanup(root);
  }
});

test("clarify: a precise declaration has no flags (feat-054)", () => {
  const root = clarifyFixture({
    behavior: "The export command writes a CSV file of every invoice.",
    verification: "Runner tests: the export command writes one CSV row per invoice.",
  });
  try {
    const result = run(root, "clarify", ["feat-001"]);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /^Flags: none$/m);
  } finally {
    cleanup(root);
  }
});

test("clarify --record: writes clarifications to the state shard, [] as none (feat-054)", () => {
  const root = clarifyFixture();
  write(root, "docs/USAGE.md", "# Usage\n");
  try {
    write(root, "answers.json", JSON.stringify([
      { question: "Which errors?", answer: "A missing output folder is reported and nothing is written.", source: "human" },
      { question: "Which columns?", answer: "Those listed in the usage doc.", source: "docs/USAGE.md:1" },
    ]));
    const recorded = run(root, "clarify", ["feat-001", "--record", "answers.json"]);
    assert.equal(recorded.exit, 0, recorded.output);
    const shard = JSON.parse(readFileSync(path.join(root, ".harness/state/feat-001.json"), "utf8"));
    assert.equal(shard.state, "planned");
    assert.equal(shard.clarifications.length, 2);
    assert.equal(shard.clarifications[1].source, "docs/USAGE.md:1");
    assert.equal(run(root, "arch:sharded-state").exit, 0);
    assert.match(run(root, "clarify", ["feat-001"]).stdout, /Recorded: 2 clarification\(s\)/);

    write(root, "none.json", "[]");
    assert.equal(run(root, "clarify", ["feat-001", "--record", "none.json"]).exit, 0);
    assert.equal(JSON.parse(readFileSync(path.join(root, ".harness/state/feat-001.json"), "utf8")).clarifications, "none");
  } finally {
    cleanup(root);
  }
});

test("clarify --record: rejects entries without question, answer or source, and unknown sources (feat-054)", () => {
  const root = clarifyFixture();
  try {
    for (const [entry, message] of [
      [{ answer: "a", source: "human" }, /entry 1 is missing question/],
      [{ question: "q", source: "human" }, /entry 1 is missing answer/],
      [{ question: "q", answer: "a", source: "  " }, /entry 1 is missing source/],
      [{ question: "q", answer: "a", source: "docs/NOPE.md" }, /source docs\/NOPE\.md is neither "human" nor a path/],
    ]) {
      write(root, "answers.json", JSON.stringify([entry]));
      const result = run(root, "clarify", ["feat-001", "--record", "answers.json"]);
      assert.equal(result.exit, 1, result.output);
      assert.match(result.stderr, message);
    }
    write(root, "answers.json", '"skipped"');
    assert.match(run(root, "clarify", ["feat-001", "--record", "answers.json"]).stderr, /only by activate --skip-clarify/);
    assert.equal("clarifications" in JSON.parse(readFileSync(path.join(root, ".harness/state/feat-001.json"), "utf8")), false);
  } finally {
    cleanup(root);
  }
});

test("activate: refuses an unclarified feature and names clarify (feat-054)", () => {
  const root = clarifyFixture();
  try {
    const result = run(root, "activate", ["feat-001"]);
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /feat-001 has no clarifications recorded — run npm run clarify -- feat-001/);
    assert.equal(JSON.parse(readFileSync(path.join(root, ".harness/state/feat-001.json"), "utf8")).state, "planned");
  } finally {
    cleanup(root);
  }
});

test("activate: accepts recorded clarifications and keeps them through verify-feature's shard rewrite (feat-054)", () => {
  const answers = [{ question: "q", answer: "a", source: "human" }];
  const root = clarifyFixture({ clarifications: answers });
  try {
    assert.equal(run(root, "activate", ["feat-001"]).exit, 0);
    assert.equal(run(root, "record-feature-pass", ["feat-001", "verified"]).exit, 0);
    const shard = JSON.parse(readFileSync(path.join(root, ".harness/state/feat-001.json"), "utf8"));
    assert.equal(shard.state, "passing");
    assert.deepEqual(shard.clarifications, answers);
  } finally {
    cleanup(root);
  }
});

test("activate --skip-clarify: activates, records skipped, and the brief shows it (feat-054)", () => {
  const root = clarifyFixture();
  try {
    assert.equal(run(root, "activate", ["feat-001", "--bogus"]).exit, 1);
    const result = run(root, "activate", ["feat-001", "--skip-clarify"]);
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /without clarification/);
    assert.deepEqual(JSON.parse(readFileSync(path.join(root, ".harness/state/feat-001.json"), "utf8")), {
      state: "active",
      evidence: "",
      clarifications: "skipped",
    });
    assert.match(run(root, "brief").stdout, /clarifications: skipped — activated with --skip-clarify/);
  } finally {
    cleanup(root);
  }
});

test("typecheck: rejects a malformed clarifications record in a shard (feat-054)", () => {
  const root = clarifyFixture({ clarifications: [{ question: "q" }] });
  try {
    const result = run(root, "arch:sharded-state");
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /feat-001\.json clarifications entry 1 is missing answer/);
  } finally {
    cleanup(root);
  }
});

// ---- feat-038 (D-049): new features run each check once -------------------

function addFeatureLayer3(checkScript) {
  const root = featureListFixture([]);
  try {
    if (checkScript !== undefined) {
      write(root, "package.json", `${JSON.stringify({ name: "x", scripts: checkScript === null ? {} : { check: checkScript } }, null, 2)}\n`);
    }
    const result = run(root, "add-feature", ["feat-001", "One"]);
    assert.equal(result.exit, 0, result.output);
    const layers = JSON.parse(readFileSync(path.join(root, "feature_list.json"), "utf8")).features[0].layers;
    assert.deepEqual(layers.slice(0, 2).map((layer) => layer.cmd), ["npm run lint", "npm run test"]);
    return layers[2].cmd;
  } finally {
    cleanup(root);
  }
}

test("add-feature: Layer 3 runs the check chain without the lint and test steps Layers 1-2 already ran (feat-038)", () => {
  assert.equal(
    addFeatureLayer3("npm run lint && npm run typecheck && npm run test && npm run build && npm run e2e && npm run verify-all && npm run quality"),
    "npm run typecheck && npm run build && npm run e2e && npm run verify-all && npm run quality",
  );
  // This repository's own check script reduces the same way.
  const own = JSON.parse(readFileSync(path.resolve(path.dirname(RUNNER), "..", "package.json"), "utf8")).scripts["check-full"];
  assert.doesNotMatch(addFeatureLayer3(own), /npm run (lint|test)\b/);
});

test("add-feature: with check-arch in the check chain, new features' Layer 3 runs the architecture rules (feat-040)", () => {
  assert.equal(
    addFeatureLayer3("npm run lint && npm run check-arch && npm run typecheck && npm run test && npm run build && npm run e2e && npm run verify-all && npm run quality"),
    "npm run check-arch && npm run typecheck && npm run build && npm run e2e && npm run verify-all && npm run quality",
  );
});

test("add-feature: Layer 3 keeps npm run check whenever the check script is not a plain chain with both steps (feat-038)", () => {
  assert.equal(addFeatureLayer3(undefined), "npm run check", "no package.json");
  assert.equal(addFeatureLayer3(null), "npm run check", "no check script");
  assert.equal(addFeatureLayer3("make check"), "npm run check", "not npm run steps");
  assert.equal(addFeatureLayer3("npm run lint && npm run test || true"), "npm run check", "||");
  assert.equal(addFeatureLayer3("npm run lint; npm run test; npm run build"), "npm run check", ";");
  assert.equal(addFeatureLayer3("npm run lint && npm run build"), "npm run check", "no test step to skip");
  assert.equal(addFeatureLayer3("npm run lint && npm run test"), "npm run check", "nothing left after removing both");
});

test("feature ids must be safe file names, with or without a featureIdPattern (#103)", () => {
  const root = fixture();
  write(root, "feature_list.json", `${JSON.stringify({ features: [] }, null, 2)}\n`);
  try {
    for (const id of ["../../escaped", "a/b", "feat:1"]) {
      const result = run(root, "add-feature", [id, "Bad", "id"]);
      assert.equal(result.exit, 1, `${id}: ${result.output}`);
      assert.match(result.stderr, /is not a safe file name/);
    }
    assert.ok(!existsSync(path.join(path.dirname(path.dirname(root)), "escaped.json")), "nothing written outside the repository");
  } finally {
    cleanup(root);
  }
  const declared = splitFeatureFixture([
    { id: "a/b", name: "Bad", behavior: "b", verification: "v", dependencies: [], layers: [{ label: "L", cmd: "true", repair: "r" }] },
  ]);
  try {
    const result = run(declared, "typecheck");
    assert.equal(result.exit, 1, result.output);
    assert.match(result.stderr, /feature id "a\/b" is not a safe file name/);
  } finally {
    cleanup(declared);
  }
});

test("a truncated state shard fails naming the file instead of a bare SyntaxError (#104)", () => {
  const root = splitFeatureFixture([{ id: "feat-001", state: "planned", dependencies: [], layers: [] }]);
  write(root, ".harness/state/feat-001.json", '{ "state": "pass');
  try {
    const result = run(root, "activate", ["feat-001"]);
    assert.equal(result.exit, 1, result.output);
    assert.match(result.stderr, /\.harness[\\/]state[\\/]feat-001\.json is not valid JSON/);
    assert.doesNotMatch(result.stderr, /SyntaxError/);
  } finally {
    cleanup(root);
  }
});

// ---- Low-severity review fixes (#118–#124) ---------------------------------------------

test("feature graph: a dependency cycle or a self-dependency fails, naming the cycle (#118)", () => {
  const cycle = featureListFixture([
    { id: "feat-a", state: "planned", dependencies: ["feat-b"] },
    { id: "feat-b", state: "planned", dependencies: ["feat-a"] },
  ]);
  try {
    const result = run(cycle, "arch:wip-contract");
    assert.equal(result.exit, 1, result.output);
    assert.match(result.stderr, /dependency cycle: feat-a -> feat-b -> feat-a/);
  } finally {
    cleanup(cycle);
  }
  const self = featureListFixture([{ id: "feat-a", state: "planned", dependencies: ["feat-a"] }]);
  try {
    const result = run(self, "arch:wip-contract");
    assert.equal(result.exit, 1, result.output);
    assert.match(result.stderr, /dependency cycle: feat-a -> feat-a/);
  } finally {
    cleanup(self);
  }
});
