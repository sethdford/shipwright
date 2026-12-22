import { describe, expect, test } from "bun:test";
import type { PipelineRouteOutcome } from "../../contexts/delivery";
import { createInMemoryDurability } from "../../testing/in-memory-durability";
import { BunProcessRunner } from "../process/bun-process-runner";
import { buildPipelineIntelligenceAdapter } from "./pipeline-intelligence";

const ISSUE = { title: "Fix typo in README", body: "One word.", labels: ["docs"], issueNumber: 7 };

function adapter(mode?: string) {
  const env = mode ? { SHIPWRIGHT_ROUTE_MODE: mode } : {};
  const intel = buildPipelineIntelligenceAdapter(
    env,
    createInMemoryDurability(() => Date.now()),
    new BunProcessRunner(),
  );
  const route = async () => {
    const r = await intel.routeWork?.(ISSUE);
    if (!r?.ok) throw new Error("no route");
    return r.value;
  };
  return { intel, route };
}

describe("the router behind the pipeline", () => {
  test("applies its choice only when asked to", async () => {
    expect((await adapter().route()).applies).toBe(false);
    expect((await adapter("shadow").route()).applies).toBe(false);
    expect((await adapter("apply").route()).applies).toBe(true);
  });

  test("gives a retry more room only when the agent ran out of it", async () => {
    const retryTier = async (agentFailure?: PipelineRouteOutcome["agentFailure"]) => {
      const { intel, route } = adapter("apply");
      const first = await route();
      expect(first.tier).toBe("xs");
      await intel.recordRouteOutcome?.({
        decisionId: first.decisionId,
        result: "failure",
        costUsd: 1,
        ...(agentFailure ? { agentFailure } : {}),
      });
      return (await route()).tier;
    };
    expect(await retryTier("max_turns")).toBe("s");
    expect(await retryTier("budget")).toBe("s");
    expect(await retryTier("auth")).toBe("xs");
    expect(await retryTier()).toBe("xs");
  });
});
