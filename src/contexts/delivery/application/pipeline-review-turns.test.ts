import { describe, expect, test } from "bun:test";
import type { TaskSpec } from "../../../shared/kernel/ports";
import { makePipelinePorts } from "../../../testing/fake-pipeline-ports";
import { parsePipelineArgs } from "../domain/pipeline-args";
import { planTeam, REVIEW_MAX_TURNS } from "../domain/team-planner";
import { runPipelineCommand } from "./pipeline";

describe("reviewers get enough turns to reach a verdict", () => {
  test("every reviewer role the team planner makes gets REVIEW_MAX_TURNS", () => {
    for (const labels of [["feature"], ["security"]]) {
      const team = planTeam({ tier: "l", complexity: 7, labels, requestedAgents: 4 });
      const reviewers = team.roles.filter((r) =>
        ["evaluator", "security-specialist", "test-specialist"].includes(r.role),
      );
      expect(reviewers.length).toBeGreaterThan(0);
      for (const r of reviewers) expect(r.maxTurns).toBe(REVIEW_MAX_TURNS);
    }
    expect(REVIEW_MAX_TURNS).toBeGreaterThanOrEqual(15);
  });

  test("a review with no evaluator role in the team still gets REVIEW_MAX_TURNS", async () => {
    const env = makePipelinePorts();
    const seen: TaskSpec[] = [];
    const run = env.ports.agent.runTask.bind(env.ports.agent);
    env.ports.agent.runTask = (req) => {
      seen.push(req);
      return run(req);
    };
    const args = parsePipelineArgs(["start", "--goal", "Add JWT", "--skip-gates"]);
    if (!args.ok) throw new Error(args.error);
    const res = await runPipelineCommand(args.value, env.ports, () => {});
    expect(res.ok && res.value.status === "complete").toBe(true);
    const reviews = seen.filter((r) => r.prompt.includes("VERDICT"));
    expect(reviews.length).toBeGreaterThan(0);
    for (const r of reviews) expect(r.maxTurns).toBe(REVIEW_MAX_TURNS);
  });
});
