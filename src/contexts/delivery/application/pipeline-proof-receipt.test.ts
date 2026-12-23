import { describe, expect, test } from "bun:test";
import type { PipelineState, StageId, StageStatus } from "../domain/pipeline-types";
import { planTeam } from "../domain/team-planner";
import { stageLeaves } from "./pipeline-proof-receipt";

const RUN = { model: "", commitSha: "abcdef1234567890", at: "2026-12-23T00:00:00Z" };

function finished(statuses: Partial<Record<StageId, StageStatus>>): PipelineState {
  const stages = Object.keys(statuses).map((id) => ({
    id,
    enabled: true,
    gate: "auto",
    config: {},
  }));
  return {
    runId: "run-1",
    issueNumber: "7",
    stages,
    stageStatuses: statuses,
    templateDefaults: {},
  } as unknown as PipelineState;
}

describe("the receipt's record of who did which stage", () => {
  const team = planTeam({ complexity: 5, labels: [], requestedAgents: 1 });

  test("names the agent and model of each finished stage, and no agent for Shipwright's own code", () => {
    const state = finished({
      intake: "complete",
      plan: "complete",
      build: "complete",
      test: "complete",
      review: "complete",
      design: "skipped",
      pr: "running",
    });
    const leaves = stageLeaves(state, team, RUN);
    expect(leaves.map((l) => [l.tool, l.actor, l.modelFamily])).toEqual([
      ["stage:intake", "shipwright", ""],
      ["stage:plan", "planner", "opus"],
      ["stage:build", "builder", "opus"],
      ["stage:test", "shipwright", ""],
      ["stage:review", "evaluator", "opus"],
    ]);
    expect(leaves.every((l) => l.digest === "complete:abcdef123456")).toBe(true);
  });

  test("a model that the person chose is the one on record", () => {
    const [leaf] = stageLeaves(finished({ build: "complete" }), team, { ...RUN, model: "sonnet" });
    expect(leaf?.modelFamily).toBe("sonnet");
  });
});
