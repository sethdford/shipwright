import { expect, test } from "bun:test";
import { join } from "node:path";
import { FakeProcessRunner } from "../../testing/fake-process-runner";
import { createTestEnv } from "../../testing/test-env";
import { SqliteDurability } from "../durability/sqlite";
import { DurabilityCostStore } from "../state/durability-cost-store";
import { commandAgent } from "./command-agent";

test("what a command spends on the model is in the ledger that the daily budget reads", async () => {
  const env = createTestEnv();
  try {
    using durability = SqliteDurability.open(join(env.stateDir, "durability.db"));
    const vars = { HOME: env.home, SHIPWRIGHT_SANDBOX_BACKEND: "bwrap", PATH: "/usr/bin" };
    const stdout = JSON.stringify({
      ...{ type: "result", subtype: "success", is_error: false, result: "ok" },
      ...{ session_id: "s-1", total_cost_usd: 0.42 },
      usage: { input_tokens: 500, output_tokens: 120 },
    });
    const result = { exitCode: 0, stdout, stderr: "", timedOut: false };
    const claude = new FakeProcessRunner([{ prefix: ["bwrap"], result }]);
    const agent = commandAgent(vars, claude, durability, "decompose");
    await agent.runTask({
      ...{ prompt: "p", cwd: env.home, model: "opus", effort: "medium", allowedTools: [] },
      ...{ maxTurns: 1, maxBudgetUsd: 1, timeoutMs: 1000 },
    });
    const rows = await new DurabilityCostStore(durability, env.home).readCostEntries();
    expect(rows).toMatchObject([{ costUsd: 0.42, stage: "decompose", costSource: "reported" }]);
  } finally {
    env.cleanup();
  }
});
