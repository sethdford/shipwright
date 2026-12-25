import { expect, test } from "bun:test";
import type { AgentRunner, TaskSpec } from "../../../shared/kernel/ports";
import { withFallbackModel } from "./fallback-model";

test("each call names the model that takes over, unless it is its own", async () => {
  const seen: unknown[] = [];
  const note = async (spec: { fallbackModel?: string }) => {
    seen.push(spec.fallbackModel);
    return {} as never;
  };
  const agent = { decide: note, runTask: note } as unknown as AgentRunner;
  const { agent: safe } = withFallbackModel({ agent }, "sonnet");
  await safe.runTask({ model: "opus" } as TaskSpec);
  await safe.runTask({ model: "claude-sonnet-5-6" } as TaskSpec);
  await safe.decide({ model: "opus" } as never);
  expect(seen).toEqual(["sonnet", undefined, "sonnet"]);
  expect(withFallbackModel({ agent }, "").agent).toBe(agent);
});
