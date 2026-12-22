import { describe, expect, test } from "bun:test";
import type { AgentRunner } from "../../../shared/kernel/ports";
import { err, ok } from "../../../shared/kernel/result";
import type { AgentCost } from "../loop-ports";
import { meteredAgent } from "./metered-agent";

const usage = { costUsd: 0.25, inputTokens: 10, outputTokens: 5, durationMs: 1 };
const nothing = { costUsd: 0, inputTokens: 0, outputTokens: 0, durationMs: 1 };
const spec: Parameters<AgentRunner["runTask"]>[0] = {
  prompt: "Build it",
  cwd: "/repo",
  model: "opus",
  effort: "high",
  allowedTools: [],
  maxTurns: 1,
  maxBudgetUsd: 1,
  timeoutMs: 1000,
};

const agentThat = (runTask: AgentRunner["runTask"]): AgentRunner => ({
  runTask,
  decide: async () => err({ kind: "execution", message: "unused", usage }),
});

function ledger() {
  const entries: AgentCost[] = [];
  return { entries, record: async (e: AgentCost) => void entries.push(e) };
}

describe("meteredAgent", () => {
  test("has written the cost of a call before the caller gets its answer", async () => {
    const costs = ledger();
    const agent = agentThat(async () => ok({ summary: "done", usage, turns: 1, sessionId: "s" }));
    const res = await meteredAgent(agent, costs, "7").runTask(spec);
    expect(res.ok && res.value.summary).toBe("done");
    expect(costs.entries).toEqual([
      { costUsd: 0.25, inputTokens: 10, outputTokens: 5, model: "opus", issueNumber: "7" },
    ]);
  });

  test("writes the cost of a call that failed", async () => {
    const costs = ledger();
    const agent = agentThat(async () => err({ kind: "max_turns", message: "stopped", usage }));
    const res = await meteredAgent(agent, costs).runTask(spec);
    expect(res.ok).toBe(false);
    expect(costs.entries).toMatchObject([{ costUsd: 0.25, issueNumber: "" }]);
  });

  test("writes nothing for a call that never reached the model", async () => {
    const costs = ledger();
    const agent = agentThat(async () =>
      err({ kind: "execution", message: "offline", usage: nothing }),
    );
    await meteredAgent(agent, costs).runTask(spec);
    expect(costs.entries).toEqual([]);
  });

  test("stops the run when a cost cannot be written: the cap would no longer hold", async () => {
    const agent = agentThat(async () => ok({ summary: "done", usage, turns: 1, sessionId: "s" }));
    const costs = { record: () => Promise.reject(new Error("disk full")) };
    expect(meteredAgent(agent, costs).runTask(spec)).rejects.toThrow("disk full");
  });
});
