import { describe, expect, test } from "bun:test";
import type { AgentFailureKind } from "../../../shared/kernel/ports";
import { err, ok } from "../../../shared/kernel/result";
import { makePipelinePorts, TEMPLATE } from "../../../testing/fake-pipeline-ports";
import { parsePipelineArgs } from "../domain/pipeline-args";
import type { PipelinePorts, PipelineRouteAdvice, PipelineRouteOutcome } from "../pipeline-ports";
import { runPipelineCommand } from "./pipeline";

const ARTIFACTS = "/repo/.claude/pipeline-artifacts";
const START = ["start", "--goal", "Rework the parser", "--skip-gates", "--self-heal", "0"];

async function run(args: readonly string[], ports: PipelinePorts) {
  const parsed = parsePipelineArgs(args);
  if (!parsed.ok) throw new Error(parsed.error);
  const res = await runPipelineCommand(parsed.value, ports, () => {});
  return res.ok ? res.value.status : res.error.message;
}

/** What the cost ledger got from this process; a real build loop writes its own part. */
const spent = (env: ReturnType<typeof makePipelinePorts>): number =>
  env.recordedCosts.reduce((sum, c) => sum + c.costUsd, 0);

/** A router that says "large, 3 attempts", and a log of the outcomes it is told. */
function withRouter(
  applies: PipelineRouteAdvice["applies"],
  opts: Parameters<typeof makePipelinePorts>[0] = {},
) {
  const env = makePipelinePorts(opts);
  const outcomes: PipelineRouteOutcome[] = [];
  const intelligence: NonNullable<PipelinePorts["intelligence"]> = {
    gateUntrusted: () => ({ allowed: true }),
    routeWork: async () =>
      ok({
        decisionId: "d-1",
        applies,
        tier: "l",
        score: 70,
        model: "opus",
        effort: "high",
        attempts: 3,
        budgetUsd: 30,
        template: "standard",
        reasons: [],
      }),
    recordRouteOutcome: async (o) => {
      outcomes.push(o);
    },
  };
  return { ...env, outcomes, ports: { ...env.ports, intelligence } };
}

/** Every candidate's own tests fail, so the build uses all the attempts it has. */
function countCandidates(ports: PipelinePorts) {
  const seen = { loops: 0 };
  const counted: PipelinePorts = {
    ...ports,
    commands: {
      run: async (_cmd, dir) => {
        const passed = dir !== "/tmp/scratch";
        return ok({ passed, timedOut: false, tail: "" });
      },
    },
    loopRunner: {
      runBuildLoop: async () => {
        seen.loops += 1;
        return ok({ output: "LOOP_COMPLETE", costUsd: 1 });
      },
    },
  };
  return { seen, ports: counted };
}

const failingAgent = (kind: AgentFailureKind, costUsd: number): PipelinePorts["agent"] => {
  const failed = async () =>
    err({
      kind,
      message: `agent stopped: ${kind}`,
      usage: { costUsd, inputTokens: 10, outputTokens: 5, durationMs: 1 },
    });
  return { decide: failed, runTask: failed };
};

describe("the router's choice", () => {
  test("in apply mode reaches the build stage, not only the intake report", async () => {
    const env = withRouter("all");
    const { seen, ports } = countCandidates(env.ports);
    expect(await run(START, ports)).toBe("complete");
    expect(seen.loops).toBe(3);
    expect(env.artifacts.get(`${ARTIFACTS}/team-plan.md`)).toContain("**Tier:** l");
  });

  test("survives a pause and a resume", async () => {
    const env = withRouter("all");
    const { seen, ports } = countCandidates(env.ports);
    expect(await run(["start", "--goal", "Rework the parser"], ports)).toBe("waiting_approval");
    await run(["approve", "plan"], ports);
    expect(await run(["resume"], ports)).toBe("complete");
    expect(seen.loops).toBe(3);
  });

  test("in shadow mode is logged and changes nothing, also not the reported team", async () => {
    const plain = makePipelinePorts();
    await run(START, plain.ports);
    const env = withRouter("nothing");
    const { seen, ports } = countCandidates(env.ports);
    expect(await run(START, ports)).toBe("complete");
    expect(seen.loops).toBe(1);
    const plan = `${ARTIFACTS}/team-plan.md`;
    expect(env.artifacts.get(plan)).toBe(plain.artifacts.get(plan) ?? "");
    const intake = JSON.parse(env.artifacts.get(`${ARTIFACTS}/intake.json`) ?? "{}");
    expect(intake).toMatchObject({ route_decision_id: "d-1", route_applied: false });
  });
});

describe("a router that only sizes the team", () => {
  const plan = `${ARTIFACTS}/team-plan.md`;

  test("brings the stronger team, without more attempts or a higher budget", async () => {
    const env = withRouter("size");
    const { seen, ports } = countCandidates(env.ports);
    expect(await run(START, ports)).toBe("complete");
    expect(seen.loops).toBe(1);
    const team = env.artifacts.get(plan) ?? "";
    expect(team).toContain("**Tier:** l");
    expect(team).toContain("| architect |");
    expect(team).toContain("**Budget Cap:** $12.00");
    expect(env.artifacts.has(`${ARTIFACTS}/test-audit.md`)).toBe(true);
  });

  test("a test specialist that finds an unnoticed failure sends the change back", async () => {
    const env = withRouter("size");
    const agent: PipelinePorts["agent"] = {
      ...env.ports.agent,
      runTask: async (req) => {
        const res = await env.ports.agent.runTask(req);
        if (!res.ok || !req.prompt.includes("Test Specialist")) return res;
        const summary = "[Blocking] no test for empty input\nVERDICT: REQUEST_CHANGES";
        return ok({ ...res.value, summary });
      },
    };
    expect(await run(START, { ...env.ports, agent })).toBe("failed");
    expect(env.artifacts.has(`${ARTIFACTS}/review.md`)).toBe(false);
  });

  test("leaves an issue alone whose size a person's label already tells", async () => {
    const env = withRouter("size");
    await run([...START, "--labels", "docs"], env.ports);
    expect(env.artifacts.get(plan)).toContain("**Tier:** xs");
    expect(env.artifacts.get(plan)).toContain("**Budget Cap:** $2.00");
    const intake = JSON.parse(env.artifacts.get(`${ARTIFACTS}/intake.json`) ?? "{}");
    expect(intake.route_applied).toBe(false);
  });
});

describe("what the router learns from a run", () => {
  test("nothing while the run waits for a person, then one success with the whole cost", async () => {
    const stages = TEMPLATE.stages.map((s) => ({
      ...s,
      gate: s.id === "review" ? ("approve" as const) : ("auto" as const),
    }));
    const env = withRouter("all", { template: { ...TEMPLATE, stages } });
    await run(["start", "--goal", "Rework the parser"], env.ports);
    expect(env.outcomes).toEqual([]);
    const beforePause = spent(env);
    expect(beforePause).toBeGreaterThan(0);

    await run(["approve", "review"], env.ports);
    await run(["resume"], env.ports);
    expect(env.outcomes).toHaveLength(1);
    expect(env.outcomes[0]?.result).toBe("success");
    expect(spent(env)).toBeGreaterThan(beforePause);
    expect(env.outcomes[0]?.costUsd).toBeCloseTo(spent(env));
  });

  test("why the agent failed, so a retry can get more room", async () => {
    const env = withRouter("all");
    const agent = failingAgent("max_turns", 0.3);
    expect(await run(START, { ...env.ports, agent })).toBe("failed");
    expect(env.outcomes[0]).toMatchObject({ result: "failure", agentFailure: "max_turns" });
  });
});

describe("what a failed stage cost", () => {
  test("is recorded for a failed plan", async () => {
    const env = makePipelinePorts();
    await run(START, { ...env.ports, agent: failingAgent("refusal", 0.3) });
    expect(env.recordedCosts).toMatchObject([{ costUsd: 0.3, inputTokens: 10, outputTokens: 5 }]);
  });

  test("a plan or a design that ran into its limit costs money, and the goal takes its place", async () => {
    const env = makePipelinePorts();
    await run(START, { ...env.ports, agent: failingAgent("budget", 0.3) });
    const plan = env.artifacts.get(`${ARTIFACTS}/plan.md`);
    expect(plan).toContain("- [ ] Rework the parser");
    expect(plan).not.toContain("agent stopped");
    expect(spent(env)).toBeGreaterThanOrEqual(0.3);
  });

  test("counts a failed build loop in the run, which wrote its own calls to the ledger", async () => {
    const env = withRouter("nothing");
    const runBuildLoop: PipelinePorts["loopRunner"]["runBuildLoop"] = async () =>
      err({ kind: "failed", message: "stuck", usage: { costUsd: 4 } });
    expect(await run(START, { ...env.ports, loopRunner: { runBuildLoop } })).toBe("failed");
    expect(env.outcomes[0]?.costUsd).toBeCloseTo(4.1);
    expect(spent(env)).toBeCloseTo(0.1);
  });

  test("is recorded for a review that asked for changes", async () => {
    const env = makePipelinePorts({ reviewSummary: "[Blocking] wrong\nVERDICT: REQUEST_CHANGES" });
    expect(await run(START, env.ports)).toBe("failed");
    expect(spent(env)).toBeCloseTo(0.2);
  });
});

test("the plan stage gets the subtasks that decompose saved for the issue", async () => {
  const env = withRouter("nothing");
  const asked: string[] = [];
  const agent: PipelinePorts["agent"] = {
    ...env.ports.agent,
    runTask: (req) => {
      if (req.prompt.includes("implementation plan")) asked.push(req.data ?? "");
      return env.ports.agent.runTask(req);
    },
  };
  const loadSubtaskPlan = async (_repo: string, issue: string) => `1. Parse issue ${issue}`;
  const intelligence = { ...env.ports.intelligence, loadSubtaskPlan };
  await run([...START, "--issue", "42"], { ...env.ports, agent, intelligence });
  expect(asked[0]).toContain("1. Parse issue 42");
});
