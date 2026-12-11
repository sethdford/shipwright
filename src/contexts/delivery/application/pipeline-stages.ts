import { type FenceToken, idempotencyKey } from "../../../shared/kernel/durability";
import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import {
  extractChecklistFromPlan,
  extractDodFromPlan,
  slugifyBranch,
} from "../domain/pipeline-machine";
import type { PipelineStartOptions, PipelineState, StageId } from "../domain/pipeline-types";
import type { PipelinePorts } from "../pipeline-ports";
import { BUILDER_TOOLS } from "./prompts";

const AGENT_TIMEOUT_MS = 600_000;

export interface StageContext {
  readonly repoRoot: string;
  readonly opts: PipelineStartOptions;
  readonly fence: FenceToken;
  readonly ports: PipelinePorts;
  readonly emit: (line: string) => void;
}

export interface StageOutcome {
  readonly updates?: Partial<PipelineState>;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly costUsd?: number;
}

async function fetchIssueDetails(
  state: PipelineState,
  ctx: StageContext,
): Promise<{ readonly goal: string; readonly labels: string[] }> {
  let goal = state.goal;
  let labels = [...state.issueLabels];
  if (state.issueNumber && !ctx.opts.noGithub && (await ctx.ports.githubReader.isAvailable())) {
    const issue = await ctx.ports.githubReader.getIssue(Number(state.issueNumber));
    if (issue.ok) {
      goal = goal || issue.value.title;
      labels = [...new Set([...labels, ...issue.value.labels])];
      ctx.emit(`  Fetched Issue #${issue.value.number}: ${issue.value.title}`);
    }
  }
  return { goal, labels };
}

async function runIntake(
  state: PipelineState,
  ctx: StageContext,
): Promise<Result<StageOutcome, AdapterError>> {
  const { goal, labels } = await fetchIssueDetails(state, ctx);
  const branch = state.branch || slugifyBranch(goal, state.issueNumber);
  const current = await ctx.ports.git.currentBranch(ctx.repoRoot);
  if (current.ok && current.value !== branch) {
    const checked = await ctx.ports.git.checkoutNewBranch(ctx.repoRoot, branch);
    if (!checked.ok) return checked;
  }
  const intakeJson = JSON.stringify(
    {
      goal,
      issue: state.issueNumber || null,
      labels,
      branch,
      base_branch: state.baseBranch,
      complexity: state.complexity,
    },
    null,
    2,
  );
  await ctx.ports.artifacts.write(
    `${ctx.repoRoot}/.claude/pipeline-artifacts/intake.json`,
    intakeJson,
  );
  if (state.issueNumber && !ctx.opts.noGithub && !ctx.opts.noGithubLabel) {
    const key = idempotencyKey("pipeline", state.runId, "intake-label", state.issueNumber);
    await ctx.ports.githubWriter.editIssueLabels(ctx.fence, key, Number(state.issueNumber), [
      "in-progress",
    ]);
  }
  return ok({ updates: { goal, issueLabels: labels, branch } });
}

async function runPlan(
  state: PipelineState,
  ctx: StageContext,
): Promise<Result<StageOutcome, AdapterError>> {
  const model = ctx.opts.model || "opus";
  const task = await ctx.ports.agent.runTask({
    prompt: "Create a concise implementation plan with a Task Checklist and Definition of Done.",
    data: state.goal,
    cwd: ctx.repoRoot,
    model,
    effort: "high",
    allowedTools: ["Read", "Glob", "Grep"],
    maxTurns: 5,
    maxBudgetUsd: 2,
    timeoutMs: AGENT_TIMEOUT_MS,
  });
  if (!task.ok) return err({ kind: "failed", message: task.error.message });
  const planMd =
    task.value.summary.trim() ||
    `# Implementation Plan\n\n## Task Checklist\n- [ ] ${state.goal}\n`;
  const artDir = `${ctx.repoRoot}/.claude/pipeline-artifacts`;
  const checklist = extractChecklistFromPlan(planMd);
  await Promise.all([
    ctx.ports.artifacts.write(`${artDir}/plan.md`, `${planMd}\n`),
    ctx.ports.artifacts.write(`${artDir}/dod.md`, extractDodFromPlan(planMd)),
    ctx.ports.artifacts.write(`${ctx.repoRoot}/.claude/pipeline-tasks.md`, checklist),
    ctx.ports.artifacts.write(`${ctx.repoRoot}/.claude/tasks.md`, checklist),
  ]);
  return ok({
    inputTokens: task.value.usage.inputTokens,
    outputTokens: task.value.usage.outputTokens,
    costUsd: task.value.usage.costUsd,
  });
}

async function runDesign(
  state: PipelineState,
  ctx: StageContext,
): Promise<Result<StageOutcome, AdapterError>> {
  const model = ctx.opts.model || "opus";
  const task = await ctx.ports.agent.runTask({
    prompt: "Create a concise architecture design document covering interfaces and data models.",
    data: state.goal,
    cwd: ctx.repoRoot,
    model,
    effort: "high",
    allowedTools: ["Read", "Glob", "Grep"],
    maxTurns: 5,
    maxBudgetUsd: 2,
    timeoutMs: AGENT_TIMEOUT_MS,
  });
  if (!task.ok) return err({ kind: "failed", message: task.error.message });
  await ctx.ports.artifacts.write(
    `${ctx.repoRoot}/.claude/pipeline-artifacts/design.md`,
    `${task.value.summary.trim() || `# Architecture Design\n\n${state.goal}`}\n`,
  );
  return ok({
    inputTokens: task.value.usage.inputTokens,
    outputTokens: task.value.usage.outputTokens,
    costUsd: task.value.usage.costUsd,
  });
}

/** Runs build inside a disposable clone and commits via ADR-0011 judged patch handoff. */
async function runBuild(
  state: PipelineState,
  ctx: StageContext,
): Promise<Result<StageOutcome, AdapterError>> {
  const baseRes = await ctx.ports.git.headSha(ctx.repoRoot);
  if (!baseRes.ok) return baseRes;
  const baseSha = baseRes.value;
  const cloneRes = await ctx.ports.handoff.prepare(ctx.repoRoot, baseSha);
  if (!cloneRes.ok) return cloneRes;
  const agentDir = cloneRes.value;
  try {
    const testCmd = ctx.opts.testCmd || (await ctx.ports.git.detectTestCmd(ctx.repoRoot));
    const goalWithErr = state.lastError
      ? `${state.goal}\n\nFix test failure:\n${state.lastError}`
      : state.goal;
    const built = await ctx.ports.loopRunner.runBuildLoop({
      repoDir: agentDir,
      goal: goalWithErr,
      testCmd,
      maxIterations: ctx.opts.maxIterations ?? 20,
      model: ctx.opts.model || "opus",
      local: ctx.opts.noGithub,
    });
    if (!built.ok) return built;
    const applied = await ctx.ports.handoff.exportAndApply(
      ctx.repoRoot,
      baseSha,
      agentDir,
      `build: ${state.goal}`,
    );
    if (!applied.ok) return applied;
    return ok({});
  } finally {
    await ctx.ports.handoff.cleanup(agentDir);
  }
}

export async function runCoreStage(
  stage: StageId,
  state: PipelineState,
  ctx: StageContext,
): Promise<Result<StageOutcome, AdapterError> | null> {
  if (stage === "intake") return runIntake(state, ctx);
  if (stage === "plan") return runPlan(state, ctx);
  if (stage === "design") return runDesign(state, ctx);
  if (stage === "build") return runBuild(state, ctx);
  return null;
}

export { BUILDER_TOOLS };
