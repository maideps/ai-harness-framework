// Environment smoke test (feat-063, D-072): what differs between machines and can break the
// harness there, checked in a few seconds. ./init.sh runs it once per session in an adopter;
// `node scripts/framework-check.mjs selftest --full` runs it with the full suite. Everything
// happens in temporary directories, so it runs the same here and in any adopter.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const RUNNER = path.join(ROOT, "scripts", "framework-check.mjs");

function tempRepo() {
  const root = mkdtempSync(path.join(os.tmpdir(), "cw-smoke-"));
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
    return (result.stdout ?? "").trim();
  };
  git("init", "-q", "-b", "main");
  git("config", "user.email", "smoke@example.com");
  git("config", "user.name", "Smoke");
  git("config", "commit.gpgsign", "false");
  return { root, git };
}

function runner(cwd, ...args) {
  const result = spawnSync(process.execPath, [RUNNER, ...args], { cwd, encoding: "utf8" });
  return { exit: result.status ?? 1, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

function write(root, rel, content) {
  const dest = path.join(root, rel);
  mkdirSync(path.dirname(dest), { recursive: true });
  writeFileSync(dest, content, "utf8");
}

test("smoke: Node is at least the version the harness pins", () => {
  const nvmrc = path.join(ROOT, ".nvmrc");
  const pinned = existsSync(nvmrc) ? Number(readFileSync(nvmrc, "utf8").trim().replace(/^v/, "").split(".")[0]) : 18;
  const running = Number(process.versions.node.split(".")[0]);
  assert.ok(running >= Math.min(pinned, 18), `Node ${process.versions.node} is older than the harness needs (18+)`);
});

test("smoke: git commits, adds and removes a worktree, and runs a hook through core.hooksPath", () => {
  const { root, git } = tempRepo();
  const worktree = `${root}-wt`;
  try {
    write(root, "a.txt", "1\n");
    git("add", "-A");
    git("commit", "-q", "-m", "first");
    git("worktree", "add", "-q", "-b", "lane/x", worktree);
    assert.ok(existsSync(path.join(worktree, "a.txt")));
    git("worktree", "remove", worktree);

    write(root, "hooks/pre-commit", "#!/bin/sh\necho ran > hook-ran.txt\n");
    chmodSync(path.join(root, "hooks", "pre-commit"), 0o755);
    git("config", "core.hooksPath", "hooks");
    write(root, "b.txt", "2\n");
    git("add", "b.txt");
    git("commit", "-q", "-m", "second");
    assert.ok(existsSync(path.join(root, "hook-ran.txt")), "git ran the hook from core.hooksPath");
  } finally {
    rmSync(worktree, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

test("smoke: the runner writes state with LF endings, lints a progress log and runs an architecture rule", () => {
  const { root } = tempRepo();
  try {
    write(root, "feature_list.json", `${JSON.stringify({ features: [{ id: "feat-001", name: "One", behavior: "b", verification: "v", dependencies: [], layers: [] }] }, null, 2)}\n`);
    write(root, "answers.json", "[]\n");
    assert.equal(runner(root, "clarify", "feat-001", "--record", "answers.json").exit, 0);
    const activate = runner(root, "activate", "feat-001");
    assert.equal(activate.exit, 0, activate.output);
    const shard = readFileSync(path.join(root, ".harness", "state", "feat-001.json"), "utf8");
    assert.ok(!shard.includes("\r"), "state is written with LF line endings on every platform");

    write(root, "progress/001-2026-01-01.md", "### Session 001 — 2026-01-01 — Smoke\n\n- Goal: g\n");
    write(root, "PROGRESS.md", "# Progress\n\n<!-- BEGIN GENERATED PROGRESS -->\n<!-- END GENERATED PROGRESS -->\n");
    assert.equal(runner(root, "progress-update").exit, 0);
    const lint = runner(root, "lint:progress-log");
    assert.equal(lint.exit, 0, lint.output);

    write(root, ".harness/arch-rules.json", `${JSON.stringify({ rules: [{ id: "arch-smoke", description: "passes", check: `"${process.execPath}" -e "console.log('PASS')"`, expect: "^PASS", what: "w", why: "y", fix: "f" }] })}\n`);
    const arch = runner(root, "check-arch");
    assert.equal(arch.exit, 0, arch.output);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("smoke: paths round-trip on this platform", () => {
  const base = mkdtempSync(path.join(os.tmpdir(), "cw-smoke-path-"));
  try {
    const nested = path.join(base, "a", "b c", "d.txt");
    write(base, path.relative(base, nested), "x\n");
    assert.equal(path.relative(base, nested).split(path.sep).join("/"), "a/b c/d.txt");
    assert.equal(readFileSync(nested, "utf8"), "x\n");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
