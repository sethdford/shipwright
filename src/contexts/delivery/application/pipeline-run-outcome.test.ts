import { describe, expect, test } from "bun:test";
import { makePipelinePorts } from "../../../testing/fake-pipeline-ports";
import { parsePipelineArgs } from "../domain/pipeline-args";
import { runPipelineCommand } from "./pipeline";
import { RUN_OUTCOME_ARTIFACT } from "./pipeline-run-outcome";

function start(goal: string, ...more: string[]) {
  const r = parsePipelineArgs(["start", "--goal", goal, "--skip-gates", ...more]);
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

const outcomeLine = (env: ReturnType<typeof makePipelinePorts>) => {
  const raw = env.artifacts.get(`/repo/${RUN_OUTCOME_ARTIFACT}`);
  expect(raw?.endsWith("\n")).toBe(true);
  return JSON.parse(raw ?? "{}") as Record<string, unknown>;
};

describe("a finished run leaves its pipeline.completed event for the shared event log", () => {
  test("a run that opened its PR records the outcome and the PR", async () => {
    const env = makePipelinePorts();
    await runPipelineCommand(start("Add JWT"), env.ports, () => {});
    const e = outcomeLine(env);
    expect(e.type).toBe("pipeline.completed");
    expect(typeof e.ts).toBe("string");
    expect(e.result).toBe("success");
    expect(typeof e.outcome).toBe("string");
    expect(e.failed_stage).toBeUndefined();
    expect([typeof e.input_tokens, typeof e.output_tokens]).toEqual(["number", "number"]);
  });

  test("a failed run records the stage and the reason the retro groups by", async () => {
    const env = makePipelinePorts({ testResults: [false] });
    await runPipelineCommand(start("Broken", "--self-heal", "0"), env.ports, () => {});
    const e = outcomeLine(env);
    expect(e.result).toBe("failure");
    expect(e.outcome).toBe("failed");
    expect(e.failed_stage).toBe("test");
    expect(String(e.reason).length).toBeGreaterThan(0);
  });

  test("a run that waits for a person records what it cost, and no outcome", async () => {
    const env = makePipelinePorts();
    const r = parsePipelineArgs(["start", "--goal", "Add JWT"]);
    if (!r.ok) throw new Error(r.error);
    await runPipelineCommand(r.value, env.ports, () => {});
    const e = outcomeLine(env);
    expect(e).toMatchObject({ type: "pipeline.waiting", cost_usd: expect.any(Number) });
    expect(e).not.toHaveProperty("outcome");
    expect(e).not.toHaveProperty("result");
    expect(typeof e.stage).toBe("string");
  });
});
