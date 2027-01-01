import { describe, expect, test } from "bun:test";
import { parsePipelineArgs, renderPipelineHelp, validateModelFlags } from "./pipeline-args";
import {
  classifyQualityFindings,
  compactGoal,
  DOMAIN_VERSION,
  decide,
  extractChecklistFromPlan,
  extractDodFromPlan,
  shouldSkipStage,
  slugifyBranch,
  TEMPLATE_VERSION,
  verifyStageArtifacts,
} from "./pipeline-machine";
import {
  parsePipelineStateMarkdown,
  renderDryRun,
  renderPipelineStateMarkdown,
} from "./pipeline-render";
import { parseTemplateJson } from "./pipeline-template";
import type { PipelineState, PipelineTemplate } from "./pipeline-types";

const TEMPLATE: PipelineTemplate = {
  name: "standard",
  description: "Standard feature delivery",
  defaults: { model: "opus", agents: 1 },
  stages: [
    { id: "intake", enabled: true, gate: "auto", config: {} },
    { id: "plan", enabled: true, gate: "approve", config: {} },
    { id: "design", enabled: true, gate: "auto", config: {} },
    { id: "build", enabled: true, gate: "auto", config: {} },
    { id: "test", enabled: true, gate: "auto", config: {} },
    { id: "pr", enabled: true, gate: "auto", config: {} },
  ],
};

function makeState(overrides: Partial<PipelineState> = {}): PipelineState {
  return {
    runId: "pipeline-1",
    templateName: "standard",
    templateVersion: TEMPLATE_VERSION,
    domainVersion: DOMAIN_VERSION,
    goal: "Add JWT auth",
    issueNumber: "42",
    issueBody: "",
    issueLabels: [],
    complexity: 5,
    routeDecisionId: "",
    teamTopology: "",
    templateDefaults: {},
    branch: "feat/issue-42-add-jwt-auth",
    baseBranch: "main",
    status: "pending",
    currentStage: "",
    stages: TEMPLATE.stages,
    stageStatuses: {},
    skipGates: true,
    selfHealCount: 0,
    maxSelfHeal: 2,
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
    ...overrides,
  };
}

describe("parsePipelineArgs & validateModelFlags", () => {
  test("parses subcommands, flags, and help", () => {
    expect(renderPipelineHelp()).toContain("shipwright pipeline");
    const help = parsePipelineArgs(["--help"]);
    expect(help.ok && help.value.kind === "help").toBe(true);

    const start = parsePipelineArgs([
      "start",
      "--goal",
      "Ship it",
      "--local",
      "--tdd",
      "--self-heal",
      "3",
      "--worktree=feat_1",
      "--completed-stages",
      "intake,plan",
    ]);
    expect(start.ok).toBe(true);
    if (!start.ok || start.value.kind !== "start") return;
    expect(start.value.options.noGithub).toBe(true);
    expect(start.value.options.tdd).toBe(true);
    expect(start.value.options.selfHealRetries).toBe(3);
    expect(start.value.options.worktreeName).toBe("feat_1");
    expect(start.value.options.completedStages).toEqual(["intake", "plan"]);

    const approve = parsePipelineArgs(["approve", "plan"]);
    expect(approve.ok && approve.value.kind === "approve" && approve.value.stage === "plan").toBe(
      true,
    );
    expect(parsePipelineArgs(["approve", "bogus"]).ok).toBe(false);
    expect(parsePipelineArgs(["unknown"]).ok).toBe(false);
  });

  test("validates model flags and SW_MODEL_* env overrides", () => {
    expect(validateModelFlags({ model: "opus", fallbackModel: "sonnet" }, {}).ok).toBe(true);
    expect(validateModelFlags({ model: "gpt-99", fallbackModel: "" }, {}).ok).toBe(false);
    expect(
      validateModelFlags({ model: "opus", fallbackModel: "" }, { SW_MODEL_BUILD: "bad" }).ok,
    ).toBe(false);
  });
});

describe("decide() pure pipeline state machine", () => {
  test("halts at approve gate until signal_approved arrives", () => {
    const s0 = makeState({ skipGates: false, stageStatuses: { intake: "complete" } });
    const waiting = decide(s0, { type: "start" });
    expect(waiting.state.status).toBe("waiting_approval");
    expect(waiting.effects).toEqual([
      { type: "await_signal", stage: "plan", signalName: "approve:plan" },
    ]);

    const approved = decide(waiting.state, { type: "signal_approved", stage: "plan" });
    expect(approved.state.status).toBe("running");
    expect(approved.effects).toEqual([{ type: "run_stage", stage: "plan" }]);
  });

  test("skips review/compound_quality for documentation label and design for low complexity", () => {
    const docState = makeState({ issueLabels: ["documentation"] });
    expect(shouldSkipStage("review", docState)).toBe("label");
    expect(shouldSkipStage("compound_quality", docState)).toContain("documentation");
    expect(shouldSkipStage("design", makeState({ complexity: 2 }))).toContain("complexity");
  });

  test("a small issue goes without a design, unless a person has to approve it", () => {
    const next = (tier: "s" | "m", gate: "auto" | "approve", skipGates = false) => {
      const design = { id: "design" as const, enabled: true, gate, config: {} };
      const build = { id: "build" as const, enabled: true, gate: "auto" as const, config: {} };
      const route = { tier, attempts: 1, budgetUsd: 5 };
      return decide(makeState({ stages: [design, build], route, skipGates }), {
        type: "start",
      });
    };
    expect(next("s", "auto").state.currentStage).toBe("build");
    expect(next("s", "auto").state.stageStatuses.design).toBe("skipped");
    expect(next("m", "auto").state.currentStage).toBe("design");
    expect(next("s", "approve").state.status).toBe("waiting_approval");
    // On GitHub the gates are skipped, so nobody would read the design.
    expect(next("s", "approve", true).state.stageStatuses.design).toBe("skipped");
    expect(next("m", "approve", true).state.currentStage).toBe("design");
  });

  test("a team without an architect makes no design, unless a person will look at it", () => {
    const next = (teamTopology: string, gate: "auto" | "approve", skipGates: boolean) => {
      const design = { id: "design" as const, enabled: true, gate, config: {} };
      const build = { id: "build" as const, enabled: true, gate: "auto" as const, config: {} };
      const state = makeState({ stages: [design, build], teamTopology, skipGates });
      return decide(state, { type: "start" }).state;
    };
    expect(next("planner-builder-evaluator", "auto", false).currentStage).toBe("build");
    expect(next("planner-builder-evaluator", "approve", true).currentStage).toBe("build");
    expect(next("planner-builder-evaluator", "approve", false).status).toBe("waiting_approval");
    expect(next("specialist-squad", "auto", false).currentStage).toBe("design");
    expect(next("", "auto", false).currentStage).toBe("design");
  });

  test("self-heals test failure by returning to build up to maxSelfHeal", () => {
    const s = makeState({ selfHealCount: 0, maxSelfHeal: 1 });
    const heal = decide(s, { type: "stage_failed", stage: "test", error: "1 failed" });
    expect(heal.state.selfHealCount).toBe(1);
    expect(heal.effects[0]?.type).toBe("self_heal");
    expect(heal.effects[1]).toEqual({ type: "run_stage", stage: "build" });

    const terminal = decide(heal.state, {
      type: "stage_failed",
      stage: "test",
      error: "still failing",
    });
    expect(terminal.state.status).toBe("failed");
    expect(terminal.effects).toEqual([{ type: "finish", status: "failed" }]);
  });

  test("a check that gave no answer fails the run instead of building again (ADR-0059)", () => {
    const s = makeState({ selfHealCount: 0, maxSelfHeal: 3 });
    const event = { type: "stage_failed", stage: "review", error: "no VERDICT" } as const;
    expect(decide(s, event).effects[0]?.type).toBe("self_heal");
    const stopped = decide(s, { ...event, nothingToRepair: true });
    expect(stopped.state.status).toBe("failed");
    expect(stopped.effects).toEqual([{ type: "finish", status: "failed" }]);
  });

  test("a failed check goes back to build only when the run has a build stage that is on", () => {
    const [build, other] = [TEMPLATE.stages.slice(3, 4), TEMPLATE.stages.slice(4)];
    const off = build.map((s) => ({ ...s, enabled: false }));
    for (const [stages, status, stage] of [
      [build, "running", "build"],
      [[...off, ...other], "failed", undefined],
      [other, "failed", undefined],
    ] as const) {
      const event = { type: "stage_failed", stage: "compound_quality", error: "a bug" } as const;
      const { state, effects } = decide(makeState({ stages }), event);
      expect(state.status).toBe(status);
      expect(effects.find((e) => e.type === "run_stage")?.stage).toBe(stage);
    }
  });

  test("a repair runs every check again, and keeps the other stages", () => {
    const stageStatuses = { intake: "complete", plan: "skipped", test: "complete" } as const;
    const s = makeState({ stageStatuses: { ...stageStatuses, review: "running" }, maxSelfHeal: 1 });
    const heal = decide(s, { type: "stage_failed", stage: "review", error: "a bug" });
    expect(heal.state.stageStatuses).toMatchObject({
      intake: "complete",
      plan: "skipped",
      test: "pending",
      review: "pending",
      build: "running",
    });
  });

  test("a stage that did not end well is never passed over", () => {
    for (const status of ["failed", "running", "pending"] as const) {
      const s = makeState({ skipGates: true, stageStatuses: { intake: status } });
      expect(decide(s, { type: "start" }).state.currentStage).toBe("intake");
    }
  });

  test("cancels cleanly on signal_cancelled", () => {
    const aborted = decide(makeState(), { type: "signal_cancelled", reason: "operator abort" });
    expect(aborted.state.status).toBe("aborted");
    expect(aborted.effects).toEqual([{ type: "finish", status: "aborted" }]);
  });
});

describe("pipeline helpers & markdown state", () => {
  test("parses templates, classifies quality findings, and extracts checklists/DoD", () => {
    const parsed = parseTemplateJson(JSON.stringify(TEMPLATE));
    expect(parsed.ok).toBe(true);
    expect(parseTemplateJson("not json").ok).toBe(false);

    const classified = classifyQualityFindings({
      adversarial: "- [CRITICAL] Auth bypass\n- slow timeout",
      securityAudit: "HIGH: SQL injection",
      negativeReview: "[Critical] Missing check",
    });
    expect(classified.security).toBeGreaterThanOrEqual(2);
    expect(classified.performance).toBe(1);
    expect(classified.correctness).toBe(1);
    expect(classified.route).toBe("security");

    const plan =
      "### Task Checklist\n- [ ] One\n- [ ] Two\n### Definition of Done\n- [ ] Tests pass\n";
    expect(extractChecklistFromPlan(plan)).toContain("- [ ] One");
    expect(extractDodFromPlan(plan)).toContain("- [ ] Tests pass");
    expect(slugifyBranch("Add JWT Auth!", "42")).toBe("feat/issue-42-add-jwt-auth");
    expect(
      compactGoal("Add JWT", "- [ ] Step 1\n- [ ] Step 2\n", "## Design\nStateless"),
    ).toContain("Add JWT");
    expect(verifyStageArtifacts("plan", new Set(["plan.md"])).ok).toBe(true);
    expect(verifyStageArtifacts("plan", new Set()).ok).toBe(false);
  });

  test("round-trips pipeline-state markdown and renders dry-run", () => {
    const st = makeState({
      status: "waiting_approval",
      currentStage: "plan",
      stageStatuses: { intake: "complete" },
    });
    const md = renderPipelineStateMarkdown(st, "2026-12-10T00:00:00Z", "2026-12-10T00:01:00Z", [
      "ok",
    ]);
    const parsed = parsePipelineStateMarkdown(md);
    expect(parsed.runId).toBe("pipeline-1");
    expect(parsed.status).toBe("waiting_approval");
    expect(parsed.stages.intake).toBe("complete");

    const start = parsePipelineArgs(["start", "--goal", "Demo", "--dry-run"]);
    if (start.ok && start.value.kind === "start") {
      expect(renderDryRun(TEMPLATE, start.value.options)).toContain("standard");
    }
  });
});
