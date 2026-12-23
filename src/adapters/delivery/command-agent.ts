import { meteredAgent } from "../../contexts/delivery";
import type { Durability } from "../../shared/kernel/durability";
import type { AgentRunner, ProcessRunner } from "../../shared/kernel/ports";
import { buildAgentRunner } from "../agent/build-agent-runner";
import { DurabilityCostRecorder } from "./budget-and-cost";

/**
 * The agent for a command that asks the model outside the pipeline. What each call costs goes into
 * the same ledger, under the command's name, so the daily budget sees it.
 */
export function commandAgent(
  env: Readonly<Record<string, string | undefined>>,
  runner: ProcessRunner,
  durability: Durability,
  command: string,
): AgentRunner {
  const costs = new DurabilityCostRecorder(durability, env, () => new Date(), command);
  return meteredAgent(buildAgentRunner(env, runner), costs);
}
