import { expect, test } from "bun:test";
import { ok } from "../../../shared/kernel/result";
import { makePipelinePorts, TEMPLATE } from "../../../testing/fake-pipeline-ports";
import { parsePipelineArgs } from "../domain/pipeline-args";
import { renderPipelineShow } from "../domain/pipeline-render";
import type { PipelineState } from "../domain/pipeline-types";
import { stageCount, stageModel } from "../domain/stage-settings";
import type { PipelineBuildLoopRequest } from "../pipeline-ports";
import { runPipelineCommand } from "./pipeline";

const CONFIG = {
  plan: { model: "sonnet" },
  build: { model: "haiku", max_iterations: 10 },
  review: { model: "opus" },
} as const;
const stages = TEMPLATE.stages.map((s) => ({
  ...s,
  config: s.id in CONFIG ? CONFIG[s.id as keyof typeof CONFIG] : {},
}));

async function run(...args: string[]) {
  const { ports } = makePipelinePorts({ template: { ...TEMPLATE, stages } });
  const builds: PipelineBuildLoopRequest[] = [];
  const asked: { readonly prompt: string; readonly model?: string }[] = [];
  const parsed = parsePipelineArgs(["start", "--goal", "Add JWT", "--skip-gates", ...args]);
  if (!parsed.ok) throw new Error(parsed.error);
  await runPipelineCommand(
    parsed.value,
    {
      ...ports,
      agent: {
        ...ports.agent,
        runTask: (req) => {
          asked.push(req);
          return ports.agent.runTask(req);
        },
      },
      loopRunner: {
        runBuildLoop: async (req) => {
          builds.push(req);
          return ok({ output: "✓ done" });
        },
      },
    },
    () => {},
  );
  const modelFor = (text: string) => asked.find((a) => a.prompt.includes(text))?.model;
  return { build: builds[0], plan: modelFor("implementation plan"), review: modelFor("reviewer") };
}

test("a run uses the models and the iteration limit that its template sets", async () => {
  const r = await run();
  expect(r.build).toMatchObject({ model: "haiku", maxIterations: 10 });
  expect([r.plan, r.review]).toEqual(["sonnet", "opus"]);
});

test("a flag wins over the template", async () => {
  const r = await run("--model", "opus", "--max-iterations", "3");
  expect(r.build).toMatchObject({ model: "opus", maxIterations: 3 });
  expect(r.plan).toBe("opus");
});

test("an applied route wins over the template, and unusable values fall back", () => {
  const state = { stages } as unknown as PipelineState;
  const route = {
    tier: "standard",
    attempts: 1,
    budgetUsd: 1,
  } as unknown as PipelineState["route"];
  expect(stageModel({ ...state, route }, "build", "", "sonnet")).toBe("sonnet");
  expect(stageModel(state, "test", "", undefined)).toBe("opus");
  for (const bad of [0, -1, 1.5, "10", null]) {
    const build = { ...TEMPLATE.stages[2], config: { max_iterations: bad } };
    const odd = { stages: [build] } as unknown as PipelineState;
    expect(stageCount(odd, "build", "max_iterations", 20)).toBe(20);
  }
});

test("a run names the settings that nothing reads, for the stages that it runs", async () => {
  const odd = TEMPLATE.stages.map((s) => {
    if (s.id === "build") return { ...s, config: { quality_gates: true, max_iterations: 3 } };
    return s.id === "plan" ? { ...s, enabled: false, config: { effort: "x" } } : s;
  });
  const template = { ...TEMPLATE, defaults: { test_cmd: "bun test", agents: 1 }, stages: odd };
  const parsed = parsePipelineArgs(["start", "--goal", "Add JWT", "--dry-run"]);
  if (!parsed.ok) throw new Error(parsed.error);
  const lines: string[] = [];
  await runPipelineCommand(parsed.value, makePipelinePorts({ template }).ports, (l) => {
    lines.push(l);
  });
  const named = lines.filter((l) => l.includes("does not use"));
  expect(named).toEqual([
    "  ⚠ The template sets what the pipeline does not use: defaults.agents, build.quality_gates",
  ]);
  expect(renderPipelineShow(template)).toContain("not used: defaults.agents, build.quality_gates");
});
