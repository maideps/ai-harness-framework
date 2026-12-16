import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { adopt } from "../../scripts/create-harness.mjs";
import { fixture, write, run, cleanup, baseManifest, manifestFixture, archRulesFixture, NODE, forbidRule, forbidFixture, git } from "./framework-check-helpers.mjs";

// #23: a fresh create-harness output must fail lint/arch-003 until its docs are actually
// filled in, diffed against their own template source rather than matched against bracketed
// placeholder text (which had drifted out of the templates' prose and gone silently vacuous).
test("ensureNoPlaceholders: a fresh create-harness output fails lint and arch-003 (#23)", () => {
  const root = fixture();
  try {
    adopt(root, { skipExisting: true });
    const lint = run(root, "lint");
    assert.equal(lint.exit, 1, lint.output);
    assert.match(lint.output, /README\.md is unchanged from its template/);
    assert.match(lint.output, /docs\/PRODUCT\.md is unchanged from its template/);
    assert.match(lint.output, /docs\/quality-document\.md is unchanged from its template/);
    const archCheck = run(root, "arch:no-placeholders");
    assert.equal(archCheck.exit, 1, archCheck.output);
  } finally {
    cleanup(root);
  }
});

test("ensureNoPlaceholders: passes once a doc is edited; still fails for any doc left unfilled", () => {
  const root = fixture();
  try {
    adopt(root, { skipExisting: true });
    writeFileSync(path.join(root, "README.md"), "# Real Project\n\nActual project-specific content.\n", "utf8");
    const lint = run(root, "lint");
    assert.equal(lint.exit, 1, lint.output);
    assert.doesNotMatch(lint.output, /README\.md is unchanged/);
    assert.match(lint.output, /docs\/PRODUCT\.md is unchanged from its template/);
    assert.match(lint.output, /docs\/quality-document\.md is unchanged from its template/);
  } finally {
    cleanup(root);
  }
});

test("ensureNoPlaceholders: warns when package description is still the framework description", () => {
  const root = fixture();
  try {
    adopt(root, { skipExisting: true });
    const pkgPath = path.join(root, "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    pkg.description =
      "A general-purpose AI agent harness framework for building reliable, predictable multi-session engineering workflows";
    writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");

    const lint = run(root, "lint", [], { CW_INIT_SH: "1" });
    assert.equal(lint.exit, 0, lint.output);
    assert.match(lint.output, /\[WARN\] package\.json description is still the framework's description/);

    pkg.description = "A description for my project";
    writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
    const customizedLint = run(root, "lint", [], { CW_INIT_SH: "1" });
    assert.doesNotMatch(customizedLint.output, /package\.json description is still/);
  } finally {
    cleanup(root);
  }
});

test("ensureNoPlaceholders: init.sh's CW_INIT_SH warns instead of failing, so a first run completes", () => {
  const root = fixture();
  try {
    adopt(root, { skipExisting: true });
    const result = run(root, "lint", [], { CW_INIT_SH: "1" });
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /\[WARN\] README\.md is unchanged from its template/);
    // arch-003 warns there too (feat-076); without CW_INIT_SH it is still a hard gate.
    const atStart = run(root, "arch:no-placeholders", [], { CW_INIT_SH: "1" });
    assert.equal(atStart.exit, 0, atStart.output);
    assert.match(atStart.stdout, /\[WARN\] README\.md is unchanged from its template/);
    const archCheck = run(root, "arch:no-placeholders");
    assert.equal(archCheck.exit, 1, archCheck.output);
  } finally {
    cleanup(root);
  }
});

test("ensureManifest: passes on a fully classified, self-consistent manifest", () => {
  const root = manifestFixture();
  try {
    const result = run(root, "manifest");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /PASS: Harness manifest is valid/);
  } finally {
    cleanup(root);
  }
});

// feat-029: a quoted "true" would read as false and silently turn the framework's self-tests off.
test("ensureManifest: frameworkRepository must be a boolean", () => {
  const valid = manifestFixture(baseManifest({ frameworkRepository: true }));
  const invalid = manifestFixture(baseManifest({ frameworkRepository: "true" }));
  try {
    const ok = run(valid, "manifest");
    assert.equal(ok.exit, 0, ok.output);
    const bad = run(invalid, "manifest");
    assert.equal(bad.exit, 1, bad.output);
    assert.match(bad.output, /manifest frameworkRepository must be true or false/);
  } finally {
    cleanup(valid);
    cleanup(invalid);
  }
});

test("ensureManifest: fails when .harness/manifest.json is missing", () => {
  const root = fixture();
  try {
    const result = run(root, "manifest");
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /\.harness\/manifest\.json is missing/);
  } finally {
    cleanup(root);
  }
});

test("ensureManifest: fails when a required top-level key is absent", () => {
  const manifest = baseManifest();
  delete manifest.productRoots;
  const root = manifestFixture(manifest);
  try {
    const result = run(root, "manifest");
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /missing required key productRoots/);
  } finally {
    cleanup(root);
  }
});

test("ensureManifest: fails when a declared CORE surface does not exist on disk", () => {
  const root = manifestFixture(baseManifest(), { skipCoreFile: true });
  try {
    const result = run(root, "manifest");
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /manifest core surface is missing: core-file\.txt/);
  } finally {
    cleanup(root);
  }
});

test("ensureManifest: fails when a git-tracked file is not classified by the manifest", () => {
  const root = manifestFixture(baseManifest(), { extraTrackedFiles: { "stray.txt": "unclassified\n" } });
  try {
    const result = run(root, "manifest");
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /manifest does not classify tracked file: stray\.txt/);
  } finally {
    cleanup(root);
  }
});

test("ensureManifest: defaults unlisted docs files to product-owned", () => {
  const root = manifestFixture(baseManifest(), {
    extraTrackedFiles: {
      "docs/INSTALL.md": "product docs\n",
      "docs/images/logo.svg": "<svg />\n",
    },
  });
  try {
    const result = run(root, "manifest");
    assert.equal(result.exit, 0, result.output);
  } finally {
    cleanup(root);
  }
});

test("ensureManifest: explicit docs classifications take precedence over the product default", () => {
  const manifest = baseManifest({
    core: [".harness/manifest.json", ".harness/arch-rules.json", "core-file.txt", "docs/core.md"],
    instance: ["instance-file.txt", "docs/instance.md", "docs/template-output.md"],
    templates: [{ from: "template-source.md", to: "docs/template-output.md" }],
  });
  const root = manifestFixture(manifest, {
    extraTrackedFiles: {
      "docs/core.md": "core docs\n",
      "docs/instance.md": "instance docs\n",
      "docs/template-output.md": "generated docs\n",
      "template-source.md": "template skeleton\n",
    },
  });
  try {
    const result = run(root, "manifest");
    assert.equal(result.exit, 0, result.output);
  } finally {
    cleanup(root);
  }
});

test("ensureManifest: fails when a file is claimed as both instance and template", () => {
  const manifest = baseManifest({
    instance: ["instance-file.txt", "dual.txt"],
    templates: [{ from: "dual.txt", to: "instance-file.txt" }],
  });
  const root = manifestFixture(manifest, { extraTrackedFiles: { "dual.txt": "dual\n" } });
  try {
    const result = run(root, "manifest");
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /manifest classifies dual\.txt as both instance and template/);
  } finally {
    cleanup(root);
  }
});

test("check-arch: skips cleanly when arch-rules.json is absent", () => {
  const root = fixture();
  try {
    const result = run(root, "check-arch");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /Architecture check skipped: no arch-rules\.json found/);
  } finally {
    cleanup(root);
  }
});

test("check-arch: passes with an empty rules array", () => {
  const root = archRulesFixture([]);
  try {
    const result = run(root, "check-arch");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /No architecture rules defined/);
  } finally {
    cleanup(root);
  }
});

test("check-arch: passes a rule whose command output matches the expect pattern", () => {
  const root = archRulesFixture([
    {
      id: "arch-fixture-001",
      description: "fixture rule that always matches",
      check: `${NODE} -e "console.log('OK')"`,
      expect: "OK",
      what: "should never trigger",
      why: "fixture",
      fix: "fixture",
    },
  ]);
  try {
    const result = run(root, "check-arch");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /All architecture rules pass/);
    assert.match(result.stdout, /\[PASS\]/);
  } finally {
    cleanup(root);
  }
});

test("check-arch: fails and reports what/why/fix when a rule's output does not match", () => {
  const root = archRulesFixture([
    {
      id: "arch-fixture-002",
      description: "fixture rule that never matches",
      check: `${NODE} -e "console.log('actual output')"`,
      expect: "this-will-not-match",
      what: "the fixture condition was not met",
      why: "this rule is designed to fail",
      fix: "no fix — this is a test fixture",
    },
  ]);
  try {
    const result = run(root, "check-arch");
    assert.equal(result.exit, 1);
    assert.match(result.stdout, /\[FAIL\] the fixture condition was not met/);
    assert.match(result.stdout, /Why: this rule is designed to fail/);
    assert.match(result.stdout, /Fix: no fix — this is a test fixture/);
    assert.match(result.stdout, /Architecture constraint violations found/);
  } finally {
    cleanup(root);
  }
});

test("check-arch: fails on an invalid expect regex", () => {
  const root = archRulesFixture([
    {
      id: "arch-fixture-003",
      description: "fixture rule with a broken expect pattern",
      check: `${NODE} -e "console.log('irrelevant')"`,
      expect: "(unclosed",
      what: "fixture",
      why: "fixture",
      fix: "fixture",
    },
  ]);
  try {
    const result = run(root, "check-arch");
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /has an invalid expect pattern/);
  } finally {
    cleanup(root);
  }
});

// #93: the exit code decides first; output that happens to contain the expect text no longer
// turns a failing check into a pass.
test("check-arch: fails a rule whose check exits non-zero even when its output matches expect (#93)", () => {
  const root = archRulesFixture([
    {
      id: "arch-fixture-004",
      description: "fixture rule whose check fails while naming a PASS-like file",
      check: `${NODE} -e "console.log('FAIL: unclassified PASSWORDS.txt'); process.exit(1)"`,
      expect: "PASS",
      what: "the check failed",
      why: "fixture",
      fix: "fixture",
    },
  ]);
  try {
    const result = run(root, "check-arch");
    assert.equal(result.exit, 1, result.output);
    assert.match(result.stdout, /\[FAIL\] the check failed \(check exited 1\)/);
  } finally {
    cleanup(root);
  }
});

test("check-arch: fails a command rule with no expect instead of matching everything (#93)", () => {
  const root = archRulesFixture([
    {
      id: "arch-fixture-005",
      description: "fixture rule with a misspelled expect key",
      check: `${NODE} -e "console.log('OK')"`,
      expected: "OK",
      what: "fixture",
      why: "fixture",
      fix: "fixture",
    },
  ]);
  try {
    const result = run(root, "check-arch");
    assert.equal(result.exit, 1, result.output);
    assert.match(result.stdout, /arch-fixture-005: a command rule needs a non-empty check and expect/);
  } finally {
    cleanup(root);
  }
});

test("check-arch forbid: passes when no tracked file in its paths matches (feat-041)", () => {
  const root = forbidFixture([forbidRule()], {
    "src/app.mjs": "modernCall();\n",
    "docs/notes.md": "legacyCall( is mentioned outside the rule's paths\n",
  });
  try {
    const result = run(root, "check-arch");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /All architecture rules pass/);
  } finally {
    cleanup(root);
  }
});

test("check-arch forbid: fails listing every hit as file:line, then what/why/fix (feat-041)", () => {
  const root = forbidFixture([forbidRule()], {
    "src/a.js": "ok();\nlegacyCall(1);\n",
    "src/deep/nested/b.mjs": "legacyCall(2);\r\nok();\r\nlegacyCall(3);\r\n",
  });
  try {
    const result = run(root, "check-arch");
    assert.equal(result.exit, 1, result.output);
    assert.match(result.stdout, /\[FAIL\] 3 forbidden match\(es\)/);
    assert.match(result.stdout, /src\/a\.js:2: legacyCall\(1\);/);
    assert.match(result.stdout, /src\/deep\/nested\/b\.mjs:1: legacyCall\(2\);/);
    assert.match(result.stdout, /src\/deep\/nested\/b\.mjs:3: legacyCall\(3\);/);
    assert.match(result.stdout, /What: legacyCall is banned/);
    assert.match(result.stdout, /Why: it hides errors/);
    assert.match(result.stdout, /Fix: call modernCall instead/);
  } finally {
    cleanup(root);
  }
});

test("check-arch forbid: never reports allowed or untracked paths (feat-041)", () => {
  const root = forbidFixture(
    [forbidRule({ allow: ["src/legacy/**"] })],
    { "src/legacy/old.js": "legacyCall();\n", "src/app.ts": "legacyCall(); // .ts is outside the paths glob\n" },
    { "src/new.js": "legacyCall();\n" },
  );
  try {
    const result = run(root, "check-arch");
    assert.equal(result.exit, 0, result.output);
    assert.doesNotMatch(result.stdout, /forbidden match/);
  } finally {
    cleanup(root);
  }
});

// #94: a tracked-file list larger than the 1 MiB child-output default overflowed, and the
// overflow read as "not a git repository", so every forbid rule reported SKIP and passed.
// The padding entries live only in the index (one shared empty blob), which keeps this fast.
test("check-arch forbid: still searches when git's file list exceeds 1 MiB (#94)", () => {
  const root = forbidFixture([forbidRule()], { "src/a.js": "legacyCall(1);\n" });
  try {
    const blob = spawnSync("git", ["hash-object", "-w", "--stdin"], { cwd: root, input: "", encoding: "utf8" }).stdout.trim();
    const name = "p".repeat(180);
    const entries = Array.from({ length: 7000 }, (_, i) => `100644 ${blob}\tpad/${i}-${name}\n`).join("");
    const added = spawnSync("git", ["update-index", "--index-info"], { cwd: root, input: entries, encoding: "utf8" });
    assert.equal(added.status, 0, added.stderr);
    const result = run(root, "check-arch");
    assert.equal(result.exit, 1, result.output);
    assert.match(result.stdout, /src\/a\.js:1: legacyCall\(1\);/);
    assert.doesNotMatch(result.stdout, /not a git repository/);
  } finally {
    cleanup(root);
  }
});

test("check-arch forbid: an invalid pattern or missing paths fail naming the rule; outside git it SKIPs (feat-041)", () => {
  const cases = [
    [forbidRule({ pattern: "(unclosed" }), /rule arch-ban: invalid pattern/],
    [forbidRule({ pattern: undefined }), /rule arch-ban: a forbid rule needs a pattern/],
    [forbidRule({ paths: [] }), /rule arch-ban: a forbid rule needs a non-empty paths list/],
    [forbidRule({ allow: "src/**" }), /rule arch-ban: allow must be a list of globs/],
  ];
  for (const [rule, message] of cases) {
    const root = forbidFixture([rule], { "src/a.js": "ok();\n" });
    try {
      const result = run(root, "check-arch");
      assert.equal(result.exit, 1, result.output);
      assert.match(result.stdout, message);
    } finally {
      cleanup(root);
    }
  }
  const outside = archRulesFixture([forbidRule()]);
  try {
    const result = run(outside, "check-arch", [], { GIT_CEILING_DIRECTORIES: path.dirname(outside) });
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /\[SKIP\] not a git repository — forbid rules search tracked files/);
    const broken = archRulesFixture([forbidRule({ pattern: "(unclosed" })]);
    try {
      const invalid = run(broken, "check-arch", [], { GIT_CEILING_DIRECTORIES: path.dirname(broken) });
      assert.equal(invalid.exit, 1, invalid.output);
      assert.match(invalid.stdout, /rule arch-ban: invalid pattern/);
    } finally {
      cleanup(broken);
    }
  } finally {
    cleanup(outside);
  }
});

// ---- Every MUST names its gate (feat-048) ----------------------------------

function mustRulesFixture(agents) {
  const root = archRulesFixture([{ id: "arch-001" }]);
  write(root, "AGENTS.md", agents);
  return root;
}

test("lint:must-rules: passes a fully tagged AGENTS.md and reports gate and none counts (feat-048)", () => {
  const root = mustRulesFixture([
    "## Constraints",
    "",
    "- **MUST** run the check <!-- enforced-by: npm run check -->",
    "- **MUST NOT** break the layout",
    "  <!-- source: some template -->",
    "  <!-- enforced-by: arch-001 -->",
    "- **MUST** keep features small",
    "  <!-- enforced-by: none — a judgment call -->",
    "- A plain rule that mentions MUST in passing needs no tag",
    "",
  ].join("\n"));
  try {
    const result = run(root, "lint:must-rules");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /MUST rules name what enforces them \(2 by a gate, 1 prose only/);
  } finally {
    cleanup(root);
  }
});

test("lint:must-rules: fails an untagged rule, an unknown arch rule id and a none without a reason (feat-048)", () => {
  const root = mustRulesFixture([
    "- **MUST** do one thing",
    "",
    "  <!-- enforced-by: npm run check -->",
    "- **MUST NOT** do another",
    "  <!-- enforced-by: arch-001, arch-042 -->",
    "- **MUST** do a third",
    "  <!-- enforced-by: none -->",
    "",
  ].join("\n"));
  try {
    const result = run(root, "lint:must-rules");
    assert.equal(result.exit, 1, result.output);
    assert.match(result.stderr, /AGENTS\.md:1 "- \*\*MUST\*\* do one thing…" has no <!-- enforced-by/, "a tag after a blank line does not count");
    assert.match(result.stderr, /AGENTS\.md:4 .* names arch-042, not in \.harness\/arch-rules\.json/);
    assert.doesNotMatch(result.stderr, /names arch-001/);
    assert.match(result.stderr, /AGENTS\.md:6 .* says enforced-by: none without a reason/);
  } finally {
    cleanup(root);
  }
});

// ---- check-arch: untracked-file warning (dogfooding feedback Tier 1 item 1) -

test("check-arch: warns (does not fail) when untracked files exist", () => {
  const root = archRulesFixture([]);
  spawnSync("git", ["init", "-q"], { cwd: root });
  spawnSync("git", ["add", ".harness/arch-rules.json"], { cwd: root });
  write(root, "stray.txt", "untracked\n");
  try {
    const result = run(root, "check-arch");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /\[WARN\] 1 untracked file\(s\) exist/);
    assert.match(result.stdout, /stray\.txt/);
  } finally {
    cleanup(root);
  }
});

test("check-arch: no warning when the working tree has no untracked files", () => {
  const root = archRulesFixture([]);
  spawnSync("git", ["init", "-q"], { cwd: root });
  spawnSync("git", ["add", "-A"], { cwd: root });
  try {
    const result = run(root, "check-arch");
    assert.equal(result.exit, 0, result.output);
    assert.doesNotMatch(result.stdout, /untracked file/);
  } finally {
    cleanup(root);
  }
});

test("check-arch: no warning (and no crash) outside a git repository", () => {
  const root = archRulesFixture([]);
  try {
    const result = run(root, "check-arch");
    assert.equal(result.exit, 0, result.output);
    assert.doesNotMatch(result.stdout, /untracked file/);
  } finally {
    cleanup(root);
  }
});

// ---- Medium-severity review fixes (#102–#109) ------------------------------------------

test("check-arch: the untracked-file warning names a non-ASCII file as itself, not git-quoted (#102)", () => {
  const root = archRulesFixture([]);
  spawnSync("git", ["init", "-q"], { cwd: root });
  spawnSync("git", ["add", ".harness/arch-rules.json"], { cwd: root });
  write(root, "docs/café.md", "untracked\n");
  try {
    const result = run(root, "check-arch");
    assert.equal(result.exit, 0, result.output);
    assert.match(result.stdout, /docs\/café\.md/);
    assert.doesNotMatch(result.stdout, /\\303/);
  } finally {
    cleanup(root);
  }
});
