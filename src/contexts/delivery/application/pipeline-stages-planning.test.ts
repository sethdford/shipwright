import { describe, expect, test } from "bun:test";
import { makePipelinePorts, TEMPLATE } from "../../../testing/fake-pipeline-ports";
import * as planner from "../domain/team-planner";
import * as stages from "./pipeline-stages";

interface Seen {
  prompt: string;
  maxTurns?: number;
  maxBudgetUsd?: number;
  timeoutMs?: number;
}

// biome-ignore lint/suspicious/noExplicitAny: the test builds minimal state and context objects
type Any = any;

function stateFor(complexity: number): Any {
  return {
    runId: "r1",
    templateName: "standard",
    templateVersion: 1,
    domainVersion: 1,
    goal: "Add JWT auth",
    issueBody: "",
    issueNumber: "",
    issueLabels: [],
    complexity,
    routeDecisionId: "",
    teamTopology: "",
    templateDefaults: {},
    branch: "feat/x",
    baseBranch: "main",
    status: "running",
    currentStage: "",
    stages: TEMPLATE.stages,
    stageStatuses: {},
    skipGates: false,
    selfHealCount: 0,
    maxSelfHeal: 1,
    backtrackCount: 0,
    maxBacktracks: 1,
    reassessmentSkips: [],
    prUrl: "",
    lastError: "",
    lastTestCommand: "",
    testsPassed: false,
    reviewApproved: false,
    appProofStatus: "skipped",
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
  };
}

async function planningCall(stage: "plan" | "design", complexity: number): Promise<Seen> {
  const fake = makePipelinePorts();
  const seen: Seen[] = [];
  const ports: Any = {
    ...fake.ports,
    agent: {
      ...fake.ports.agent,
      runTask: async (req: Any) => {
        seen.push(req);
        return {
          ok: true,
          value: {
            summary: "# Plan\n### Task Checklist\n- [ ] x\n",
            usage: { costUsd: 0, inputTokens: 0, outputTokens: 0, durationMs: 0 },
            turns: 1,
            sessionId: "s",
          },
        };
      },
    },
  };
  const ctx: Any = {
    repoRoot: "/repo",
    opts: { goal: "g", issueNumber: "", model: "", agents: 1, noGithub: true, noGithubLabel: true },
    fence: {},
    ports,
    emit: () => {},
  };
  await stages.runCoreStage(stage, stateFor(complexity), ctx);
  const want = stage === "plan" ? "implementation plan" : "architecture design";
  const hit = seen.find((s) => s.prompt.toLowerCase().includes(want));
  if (!hit) throw new Error(`no ${stage} agent call was recorded`);
  return hit;
}

describe("planning agent turn limits", () => {
  test("AC-1: plan agent with no role limit gets 30 turns, budget 2, timeout 600s", async () => {
    const req = await planningCall("plan", 0);
    expect(req.maxTurns).toBe(30);
    expect(req.maxBudgetUsd).toBe(2);
    expect(req.timeoutMs).toBe(600_000);
  });

  test("the plan asks the builder for no check that its sandbox cannot pass (ADR-0092)", async () => {
    const { prompt } = await planningCall("plan", 0);
    expect(prompt).toContain("Leave out the whole test suite and the full CI check");
  });

  test("AC-1: design agent with no role limit gets 30 turns, budget 2, timeout 600s", async () => {
    const req = await planningCall("design", 0);
    expect(req.maxTurns).toBe(30);
    expect(req.maxBudgetUsd).toBe(2);
    expect(req.timeoutMs).toBe(600_000);
  });

  test("AC-2: PLANNING_MAX_TURNS is 30", () => {
    expect((planner as Any).PLANNING_MAX_TURNS).toBe(30);
  });

  test("AC-2: the team planner's planner and architect roles use the constant", () => {
    const plan = planner.planTeam({
      complexity: 9,
      labels: [],
      requestedAgents: 1,
    });
    const roles = plan.roles.filter((r) => r.role === "planner" || r.role === "architect");
    expect(roles.map((r) => r.role).sort()).toEqual(["architect", "planner"]);
    for (const r of roles) expect(r.maxTurns).toBe(30);
  });

  test("AC-2: a planner-builder-evaluator run gives the plan agent 30 turns", async () => {
    const req = await planningCall("plan", 5);
    expect(req.maxTurns).toBe(30);
  });

  test("AC-2: a tournament run gives the design agent (architect) 30 turns", async () => {
    const req = await planningCall("design", 9);
    expect(req.maxTurns).toBe(30);
  });

  test("AC-3: a role's own limit of 4 wins over the default", () => {
    const limits = (stages as Any).planningLimits({ maxTurns: 4 });
    expect(limits.maxTurns).toBe(4);
    expect(limits.maxBudgetUsd).toBe(2);
    expect(limits.timeoutMs).toBe(600_000);
  });

  test("AC-3: a role's own limit of 9 wins, and no role gives 30", () => {
    const fn = (stages as Any).planningLimits;
    expect(fn({ maxTurns: 9 }).maxTurns).toBe(9);
    expect(fn(undefined).maxTurns).toBe(30);
    expect(fn({}).maxTurns).toBe(30);
  });
});
