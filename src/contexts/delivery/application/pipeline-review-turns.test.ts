import { describe, expect, test } from "bun:test";
import type { AgentFailureKind, TaskSpec } from "../../../shared/kernel/ports";
import { err } from "../../../shared/kernel/result";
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
    // The base's own instructions: the change must not be able to steer its reviewer (#8673).
    for (const r of reviews) expect(r.memoryRef).toBe("main");
  });
});

/** Runs a pipeline whose first `lost` reviews end without a verdict. */
async function runWithLostReviews(lost: number, how: AgentFailureKind | "no verdict") {
  const env = makePipelinePorts();
  let reviews = 0;
  const run = env.ports.agent.runTask.bind(env.ports.agent);
  env.ports.agent.runTask = async (req) => {
    const res = await run(req);
    if (!req.prompt.includes("VERDICT") || ++reviews > lost || !res.ok) return res;
    if (how === "no verdict") return { ok: true, value: { ...res.value, summary: "Looks fine." } };
    return err({ kind: how, message: `reviewer: ${how}`, usage: res.value.usage });
  };
  const out: string[] = [];
  const args = parsePipelineArgs(["start", "--goal", "Add JWT", "--skip-gates"]);
  if (!args.ok) throw new Error(args.error);
  const res = await runPipelineCommand(args.value, env.ports, (l) => out.push(l));
  if (!res.ok) throw new Error(res.error.message);
  const costUsd = env.recordedCosts.reduce((sum, c) => sum + c.costUsd, 0);
  return { status: res.value.status, reviews, costUsd, out: out.join("\n") };
}

describe("a review without a verdict is asked for again, not built again (ADR-0059)", () => {
  test("two lost reviews cost two more reviews and no build", async () => {
    for (const how of ["max_turns", "timeout", "no verdict"] as const) {
      const { status, reviews, out } = await runWithLostReviews(2, how);
      expect(status).toBe("complete");
      expect(out).not.toContain("Self-healing cycle");
      expect(reviews).toBe(3);
    }
  });

  test("after three the run fails without another build: no answer is no approval", async () => {
    const { status, reviews, out } = await runWithLostReviews(9, "no verdict");
    expect(status).toBe("failed");
    expect(out).not.toContain("Self-healing cycle");
    expect(reviews).toBe(3);
    expect(out).toContain("no VERDICT line in the review");
  });

  test("what the lost reviews cost is counted", async () => {
    const [none, two] = [
      await runWithLostReviews(0, "timeout"),
      await runWithLostReviews(2, "timeout"),
    ];
    expect(two.costUsd - none.costUsd).toBeCloseTo(0.2);
  });
});
