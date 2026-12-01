// Gemini CLI adapter (feat-064). Flags from the Gemini CLI documentation, NOT yet exercised:
// Gemini CLI is not installed where this was written, so the first real run may need to adjust
// them (evals/README.md says so).
//   -p <prompt>                    non-interactive run with this prompt
//   --yolo                         approve every tool call: nothing can answer prompts here
//   --output-format json           one JSON object on stdout at the end
// There is no system-prompt, turn or budget option here; the note leads the prompt and the
// trial's timeout is the only bound. Tool calls are not read (null), as for codex.
import { RUN_NOTE } from "../agent.mjs";

export const id = "gemini";
export const cliName = "Gemini CLI";
export const binEnv = "GEMINI_BIN";
export const defaultBin = "gemini";
export const windowsBin = "the gemini executable (not the npm gemini.cmd shim)";
export const ignores = ["maxTurns", "maxBudgetUsd", "freshConfig"];

export function command(prompt, { model }) {
  const args = ["-p", `${RUN_NOTE}\n\n${prompt}`, "--yolo", "--output-format", "json"];
  if (model) args.push("-m", model);
  return { args, env: {} };
}

export function parse(stdout, exit) {
  let text = null;
  try {
    const output = JSON.parse(stdout.trim());
    if (typeof output?.response === "string") text = output.response;
  } catch {
    // not JSON: leave text null; the exit code still decides the result
  }
  const ok = exit === 0;
  return {
    toolCalls: null,
    denials: [],
    unparsed: 0,
    result: { subtype: ok ? "success" : "error", isError: !ok, costUsd: null, turns: null, durationMs: null, text },
  };
}
