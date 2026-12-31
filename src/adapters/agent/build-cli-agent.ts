import type { AgentRunner, ProcessRunner } from "../../shared/kernel/ports";
import { CliAgentRunner } from "./cli-agent-runner";
import { stoppableAgent } from "./stoppable-agent";
import { transcriptKeeper } from "./transcripts";

export const sandboxBackendOf = (env: Readonly<Record<string, string | undefined>>): string =>
  (env.SHIPWRIGHT_SANDBOX_BACKEND ?? "").trim().toLowerCase();

/**
 * Builds the agent for `loop` and `pipeline`. A backend that cannot run a live agent is refused here:
 * going on without it would ignore a security setting, and going on with it would fail every call.
 */
export function buildCliAgent(
  env: Readonly<Record<string, string | undefined>>,
  runner: ProcessRunner,
): AgentRunner {
  const backend = sandboxBackendOf(env);
  if (backend && backend !== "srt") {
    throw new Error(
      `SHIPWRIGHT_SANDBOX_BACKEND=${backend} cannot run the loop or pipeline agent: it has no network, so Claude cannot reach its API. ` +
        "Use srt (npm install -g @anthropic-ai/sandbox-runtime), or unset it to keep only Claude's own Bash sandbox.",
    );
  }
  const keep = transcriptKeeper(env);
  return stoppableAgent(
    new CliAgentRunner(runner, env, { srt: backend === "srt", ...(keep ? { keep } : {}) }),
  );
}
