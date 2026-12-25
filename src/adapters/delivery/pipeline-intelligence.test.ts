import { describe, expect, test } from "bun:test";
import type { PipelineRouteOutcome } from "../../contexts/delivery";
import { createInMemoryDurability } from "../../testing/in-memory-durability";
import { BunProcessRunner } from "../process/bun-process-runner";
import { buildPipelineIntelligenceAdapter } from "./pipeline-intelligence";

const ISSUE = { title: "Fix typo in README", body: "One word.", labels: ["docs"], issueNumber: 7 };
const UNKNOWN = { title: "Format Rust candidates", body: "word ".repeat(40), labels: [] };

function adapter(mode?: string) {
  const env = mode ? { SHIPWRIGHT_ROUTE_MODE: mode } : {};
  const intel = buildPipelineIntelligenceAdapter(
    env,
    createInMemoryDurability(() => Date.now()),
    new BunProcessRunner(),
  );
  const route = async (issue: typeof ISSUE | typeof UNKNOWN = ISSUE, repoRoot = "/none/calc") => {
    const r = await intel.routeWork?.({ repoRoot, ...issue });
    if (!r?.ok) throw new Error("no route");
    return r.value;
  };
  return { intel, route };
}

describe("the router behind the pipeline", () => {
  test("sizes the team unless told to do more or nothing", async () => {
    expect((await adapter().route()).applies).toBe("size");
    expect((await adapter("shadow").route()).applies).toBe("nothing");
    expect((await adapter("aply").route()).applies).toBe("nothing");
    expect((await adapter("apply").route()).applies).toBe("all");
  });

  test("does not take a low score for a small issue when nothing is known about it", async () => {
    expect((await adapter().route(UNKNOWN)).tier).toBe("m");
    expect((await adapter("apply").route(UNKNOWN)).tier).toBe("s");
    expect((await adapter().route()).tier).toBe("xs");
    expect((await adapter().route({ ...UNKNOWN, title: "Fix a typo" })).tier).toBe("s");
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
      // Issue #7 of another repository has not failed.
      expect((await route(ISSUE, "/none/web")).tier).toBe("xs");
      return (await route()).tier;
    };
    expect(await retryTier("max_turns")).toBe("s");
    expect(await retryTier("budget")).toBe("s");
    expect(await retryTier("auth")).toBe("xs");
    expect(await retryTier()).toBe("xs");
  });
});
