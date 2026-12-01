// Claude Code adapter (feat-064): the command line and parser feat-033 built, unchanged.
import { writeFileSync } from "node:fs";
import path from "node:path";

import { claudeArgs, parseStream } from "../agent.mjs";

export const id = "claude";
export const cliName = "Claude Code CLI";
export const binEnv = "CLAUDE_BIN";
export const defaultBin = "claude";
export const windowsBin = "claude.exe";
// Every run option applies.
export const ignores = [];

export function command(prompt, { model, maxTurns, maxBudgetUsd, freshConfig }, scratch) {
  const mcpConfig = path.join(scratch, "mcp.json");
  writeFileSync(mcpConfig, '{"mcpServers":{}}\n', "utf8");
  // PowerShell tool off: the same shell, and the same allow rules, on every platform.
  const env = { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", CLAUDE_CODE_USE_POWERSHELL_TOOL: "0" };
  if (freshConfig) env.CLAUDE_CONFIG_DIR = path.join(scratch, "config");
  return { args: claudeArgs(prompt, { model, maxTurns, maxBudgetUsd, mcpConfig }), env };
}

export function parse(stdout) {
  return parseStream(stdout);
}
