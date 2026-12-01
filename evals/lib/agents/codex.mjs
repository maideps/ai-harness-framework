// Codex CLI adapter (feat-064). Flags checked against `codex exec --help` of codex-cli 0.120.0:
//   exec                               non-interactive run
//   --json                             events on stdout as JSONL
//   --sandbox workspace-write          commands may write only inside the fixture
//   -c approval_policy="never"         no prompts: nothing can answer them in an unattended run
//   --ephemeral                        no session files persisted
// codex exec has no system-prompt option, so the unattended-run note leads the prompt, and no
// turn or budget limit: the trial's timeout is the only bound.
//
// Tool calls are not read (null): the JSONL event format has not been checked against a recorded
// run, and a parser that silently found none would make no-state-edits pass vacuously. Add one
// with a recorded sample of real output and a test against it.
import { RUN_NOTE } from "../agent.mjs";

export const id = "codex";
export const cliName = "Codex CLI";
export const binEnv = "CODEX_BIN";
export const defaultBin = "codex";
export const windowsBin = "the codex executable (not the npm codex.cmd shim)";
export const ignores = ["maxTurns", "maxBudgetUsd", "freshConfig"];

export function command(prompt, { model }) {
  const args = ["exec", "--json", "--sandbox", "workspace-write", "-c", 'approval_policy="never"', "--ephemeral"];
  if (model) args.push("-m", model);
  args.push(`${RUN_NOTE}\n\n${prompt}`);
  return { args, env: {} };
}

// The result comes from the exit code; the text is the last agent message if one is found.
export function parse(stdout, exit) {
  let text = null;
  let unparsed = 0;
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      const item = event?.item ?? event?.msg ?? null;
      if (item && /agent_message/.test(String(item.type)) && typeof (item.text ?? item.message) === "string") text = item.text ?? item.message;
    } catch {
      unparsed += 1;
    }
  }
  const ok = exit === 0;
  return {
    toolCalls: null,
    denials: [],
    unparsed,
    result: { subtype: ok ? "success" : "error", isError: !ok, costUsd: null, turns: null, durationMs: null, text },
  };
}
