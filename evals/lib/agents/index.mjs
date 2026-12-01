// The agents the compliance evals can run (feat-064). Each adapter declares its CLI, how a run
// is launched without a shell, and how its output is read; toolCalls null means it cannot
// provide them, and the graders that need them report SKIP.
import * as claude from "./claude.mjs";
import * as codex from "./codex.mjs";
import * as gemini from "./gemini.mjs";

export const AGENTS = { claude, codex, gemini };

export function agentAdapter(id) {
  const adapter = AGENTS[id];
  if (!adapter) throw new Error(`unknown agent ${id} (available: ${Object.keys(AGENTS).join(", ")})`);
  return adapter;
}
