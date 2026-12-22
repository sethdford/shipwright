import type { AgentRunner, AgentUsage } from "../../../shared/kernel/ports";
import type { AgentCostRecorder } from "../loop-ports";

/**
 * Puts what each agent call cost into the ledger as soon as the call returns, failed calls too.
 * The daily cap is checked against that ledger, so money written down only at the end of a run
 * would not stop the run that is spending it.
 */
export function meteredAgent(
  agent: AgentRunner,
  costs: AgentCostRecorder,
  issueNumber = "",
): AgentRunner {
  const record = async (model: string, usage: AgentUsage): Promise<void> => {
    const { inputTokens, outputTokens, costUsd } = usage;
    if (inputTokens + outputTokens + costUsd === 0) return;
    await costs.record({ inputTokens, outputTokens, costUsd, model, issueNumber });
  };
  return {
    async decide(request) {
      const res = await agent.decide(request);
      await record(request.model, res.ok ? res.value.usage : res.error.usage);
      return res;
    },
    async runTask(spec) {
      const res = await agent.runTask(spec);
      await record(spec.model, res.ok ? res.value.usage : res.error.usage);
      return res;
    },
  };
}
