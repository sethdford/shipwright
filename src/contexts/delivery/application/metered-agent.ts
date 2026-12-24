import type { AgentRunner } from "../../../shared/kernel/ports";
import type { StageUsage } from "../domain/stage-usage";
import type { AgentCostRecorder } from "../loop-ports";
import type { SecondReviewer } from "../review-ports";

/** Writes what one agent call cost to the ledger; a call that never reached the model cost nothing. */
export async function recordUsage(
  costs: AgentCostRecorder,
  model: string,
  issueNumber: string,
  { inputTokens = 0, outputTokens = 0, costUsd = 0 }: StageUsage,
): Promise<void> {
  if (inputTokens + outputTokens + costUsd === 0) return;
  await costs.record({ inputTokens, outputTokens, costUsd, model, issueNumber });
}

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
  return {
    async decide(request) {
      const res = await agent.decide(request);
      await recordUsage(
        costs,
        request.model,
        issueNumber,
        res.ok ? res.value.usage : res.error.usage,
      );
      return res;
    },
    async runTask(spec) {
      const res = await agent.runTask(spec);
      await recordUsage(costs, spec.model, issueNumber, res.ok ? res.value.usage : res.error.usage);
      return res;
    },
  };
}

/** The same ports, with every call of their agent written to their ledger. */
export const withMeteredAgent = <
  P extends { readonly agent: AgentRunner; readonly costs: AgentCostRecorder },
>(
  ports: P,
  issueNumber: string,
): P => ({ ...ports, agent: meteredAgent(ports.agent, ports.costs, issueNumber) });

/** The same for the reviewer of another company, which has an agent of its own. */
export function withMeteredReviewer<
  P extends { readonly secondReviewer?: SecondReviewer; readonly costs: AgentCostRecorder },
>(ports: P, { issueNumber }: { readonly issueNumber: string }): P {
  const reviewer = ports.secondReviewer;
  if (!reviewer) return ports;
  const agent = meteredAgent(reviewer.agent, ports.costs, issueNumber);
  return { ...ports, secondReviewer: { ...reviewer, agent } };
}
