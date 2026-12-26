import { expect, test } from "bun:test";
import type { TaskSpec } from "../../shared/kernel/ports";
import { CliAgentRunner } from "./cli-agent-runner";

const TASK: TaskSpec = {
  ...{ prompt: "Write a plan", cwd: "/work/repo", model: "opus", effort: "high" },
  ...{ allowedTools: ["Read"], maxTurns: 6, maxBudgetUsd: 2, timeoutMs: 10_000 },
};

const answer = (message: object, exitCode = 0) =>
  new CliAgentRunner(
    {
      run: async () => ({
        ...{ exitCode, stderr: "", timedOut: false },
        stdout: JSON.stringify({ type: "result", session_id: "s-1", ...message }),
      }),
    },
    { PATH: "/usr/bin", HOME: "/home/dev" },
  ).runTask(TASK);

/** What `claude --print --output-format=json --max-budget-usd` prints when it stops at the limit. */
const STOPPED = {
  subtype: "error_max_budget_usd",
  is_error: true,
  total_cost_usd: 6,
  usage: { input_tokens: 0, output_tokens: 0 },
  modelUsage: {
    "claude-opus": { inputTokens: 900, outputTokens: 120, cacheReadInputTokens: 30, costUSD: 6 },
  },
};

test("a call that was stopped at its budget is a failure, with what it used", async () => {
  const res = await answer(STOPPED, 1);
  expect(res.ok).toBe(false);
  expect(!res.ok && res.error).toMatchObject({
    kind: "budget",
    sessionId: "s-1",
    usage: { costUsd: 6, inputTokens: 930, outputTokens: 120 },
  });
});

test("so is one that ran out of turns, was refused, or answered with an API error", async () => {
  const kind = async (message: object) => {
    const res = await answer(message);
    return res.ok ? "ok" : res.error.kind;
  };
  expect(await kind({ subtype: "error_max_turns", is_error: true })).toBe("max_turns");
  expect(await kind({ subtype: "success", stop_reason: "refusal", result: "" })).toBe("refusal");
  const broken = { subtype: "success", stop_reason: "schema_enforcement_failed", result: "{}" };
  expect(await kind(broken)).toBe("schema");
  const busy = { subtype: "success", is_error: true, result: "API Error: 529 overloaded" };
  expect(await kind(busy)).toBe("transient");
});

test("a finished call keeps its text and tokens", async () => {
  const usage = { input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 1 };
  const res = await answer({ subtype: "success", is_error: false, result: "the plan", usage });
  expect(res.ok && res.value).toMatchObject({
    summary: "the plan",
    usage: { inputTokens: 6, outputTokens: 2 },
  });
});
