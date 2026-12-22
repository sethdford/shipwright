import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import {
  compactGoal,
  extractChecklistFromPlan,
  extractDodFromPlan,
} from "../domain/pipeline-machine";
import type { PipelineState, StageId } from "../domain/pipeline-types";
import type { PipelineBuildLoopRequest } from "../pipeline-ports";
import { branchHasChanges, finishBuild } from "./pipeline-empty-build";
import { tryRunFrontierDagBuild } from "./pipeline-frontier-build";
import {
  loadGroundingContext,
  resolveTeamPlan,
  runIntake,
  type StageContext,
  type StageOutcome,
} from "./pipeline-stage-intake";
import { loadCegarRepairDirective } from "./pipeline-stage-pcc";
import { BUILDER_TOOLS } from "./prompts";

export type { StageContext, StageOutcome };

const AGENT_TIMEOUT_MS = 600_000;
const CANDIDATE_TEST_TIMEOUT_MS = 1_800_000;

export async function resolvePipelineTestCmd(
  state: PipelineState,
  ctx: StageContext,
): Promise<string> {
  if (ctx.opts.testCmd) return ctx.opts.testCmd;
  const fromTpl = state.templateDefaults.test_cmd;
  const detected = await ctx.ports.git.detectTestCmd(ctx.repoRoot);
  if (detected) return detected;
  return typeof fromTpl === "string" ? fromTpl : "";
}

function buildDataEnvelope(state: PipelineState, extras: readonly string[]): string {
  const sections = [`Goal: ${state.goal}`];
  if (state.issueBody.trim()) sections.push(`Issue Details:\n${state.issueBody.trim()}`);
  for (const x of extras) if (x.trim()) sections.push(x.trim());
  return sections.join("\n\n");
}

async function runPlan(
  state: PipelineState,
  ctx: StageContext,
): Promise<Result<StageOutcome, AdapterError>> {
  const role = resolveTeamPlan(state, ctx).roles.find((r) => r.role === "planner");
  const grounding = await loadGroundingContext(state, ctx, true);
  const task = await ctx.ports.agent.runTask({
    prompt: "Create a concise implementation plan with a Task Checklist and Definition of Done.",
    data: buildDataEnvelope(state, [grounding]),
    cwd: ctx.repoRoot,
    model: ctx.opts.model || role?.model || "opus",
    effort: role?.effort ?? "high",
    allowedTools: [...(role?.allowedTools ?? ["Read", "Glob", "Grep"])],
    maxTurns: role?.maxTurns ?? 6,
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
  const role = resolveTeamPlan(state, ctx).roles.find((r) => r.role === "architect");
  const artDir = `${ctx.repoRoot}/.claude/pipeline-artifacts`;
  const [planRes, grounding] = await Promise.all([
    ctx.ports.artifacts.read(`${artDir}/plan.md`),
    loadGroundingContext(state, ctx),
  ]);
  const task = await ctx.ports.agent.runTask({
    prompt: "Create a concise architecture design document covering interfaces and data models.",
    data: buildDataEnvelope(state, [planRes.ok ? planRes.value : "", grounding]),
    cwd: ctx.repoRoot,
    model: ctx.opts.model || role?.model || "opus",
    effort: role?.effort ?? "high",
    allowedTools: [...(role?.allowedTools ?? ["Read", "Glob", "Grep"])],
    maxTurns: role?.maxTurns ?? 6,
    maxBudgetUsd: 2,
    timeoutMs: AGENT_TIMEOUT_MS,
  });
  if (!task.ok) return err({ kind: "failed", message: task.error.message });
  await ctx.ports.artifacts.write(
    `${artDir}/design.md`,
    `${task.value.summary.trim() || `# Architecture Design\n\n${state.goal}`}\n`,
  );
  return ok({
    inputTokens: task.value.usage.inputTokens,
    outputTokens: task.value.usage.outputTokens,
    costUsd: task.value.usage.costUsd,
  });
}

async function composeBuildGoal(state: PipelineState, ctx: StageContext): Promise<string> {
  const artDir = `${ctx.repoRoot}/.claude/pipeline-artifacts`;
  const [planRes, designRes, grounding, diff] = await Promise.all([
    ctx.ports.artifacts.read(`${artDir}/plan.md`),
    ctx.ports.artifacts.read(`${artDir}/design.md`),
    loadGroundingContext(state, ctx),
    ctx.ports.git.diffText ? ctx.ports.git.diffText(ctx.repoRoot, state.baseBranch) : "",
  ]);
  const cegar = await loadCegarRepairDirective(artDir, diff, (p) => ctx.ports.artifacts.read(p));
  const base = compactGoal(
    state.goal,
    planRes.ok ? planRes.value : "",
    designRes.ok ? designRes.value : "",
  );
  const parts = [base];
  if (state.issueBody.trim()) parts.push(`## Issue Requirements\n${state.issueBody.trim()}`);
  if (grounding.trim()) parts.push(`## Grounding & Governance\n${grounding.trim().slice(0, 4000)}`);
  if (state.lastError) parts.push(`## Required Fixes From Prior Gate\n${state.lastError}`);
  if (cegar) parts.push(cegar);
  return parts.join("\n\n");
}

async function buildLoopRequest(
  state: PipelineState,
  ctx: StageContext,
  agentDir: string,
  testCmd: string,
  goal: string,
  semanticFastCmd?: string,
): Promise<PipelineBuildLoopRequest> {
  const role = resolveTeamPlan(state, ctx).roles.find((r) => r.role === "builder");
  const dodPath = `${ctx.repoRoot}/.claude/pipeline-artifacts/dod.md`;
  const hasDod = await ctx.ports.artifacts.exists(dodPath);
  const effort = ctx.opts.effort || role?.effort;
  const fastTestCmd = ctx.opts.fastTestCmd || semanticFastCmd;
  const buildCfg = state.stages.find((s) => s.id === "build")?.config;
  const rawMaxMin = Number(buildCfg?.max_minutes);
  const maxMinutes = Number.isFinite(rawMaxMin) && rawMaxMin > 0 ? rawMaxMin : undefined;
  const auditAgent = buildCfg?.audit_agent !== false && !ctx.opts.noGithub;
  return {
    repoDir: agentDir,
    goal,
    testCmd,
    ...(fastTestCmd ? { fastTestCmd } : {}),
    maxIterations: ctx.opts.maxIterations ?? 20,
    ...(maxMinutes ? { maxMinutes } : {}),
    model: ctx.opts.model || role?.model || "opus",
    ...(effort ? { effort } : {}),
    ...(hasDod ? { dodPath } : {}),
    local: ctx.opts.noGithub,
    ...(auditAgent ? { auditAgent: true } : {}),
  };
}

interface CandidateAttempt {
  readonly dir: string;
  readonly passed: boolean;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number;
  /** Set when the loop accepted ALREADY_DONE: the goal was met on the base with no change. */
  readonly alreadyDone?: string;
}

interface BuildContext {
  readonly baseSha: string;
  readonly testCmd: string;
  readonly goal: string;
  readonly fastCmd?: string;
}

async function runSingleCandidate(
  state: PipelineState,
  ctx: StageContext,
  b: BuildContext,
  verifyInsideClone: boolean,
): Promise<Result<CandidateAttempt, AdapterError>> {
  const cloneRes = await ctx.ports.handoff.prepare(ctx.repoRoot, b.baseSha);
  if (!cloneRes.ok) return cloneRes;
  const req = await buildLoopRequest(state, ctx, cloneRes.value, b.testCmd, b.goal, b.fastCmd);
  const built = await ctx.ports.loopRunner.runBuildLoop(req);
  if (!built.ok) {
    await ctx.ports.handoff.cleanup(cloneRes.value);
    return built;
  }
  let passed = true;
  if (verifyInsideClone && b.testCmd.trim()) {
    const t = await ctx.ports.commands.run(b.testCmd, cloneRes.value, CANDIDATE_TEST_TIMEOUT_MS);
    passed = t.ok && t.value.passed;
  }
  const done = /✓ ALREADY_DONE accepted on iteration \d+: ([^\n]+)/.exec(built.value.output);
  return ok({
    dir: cloneRes.value,
    passed,
    ...(done?.[1] ? { alreadyDone: done[1].trim() } : {}),
    inputTokens: built.value.inputTokens ?? 0,
    outputTokens: built.value.outputTokens ?? 0,
    costUsd: built.value.costUsd ?? 0,
  });
}

async function runTournamentCandidates(
  state: PipelineState,
  ctx: StageContext,
  b: BuildContext,
  attempts: number,
  clones: string[],
): Promise<
  Result<{ readonly winner: CandidateAttempt; readonly usage: StageOutcome }, AdapterError>
> {
  let winner: CandidateAttempt | null = null;
  let lastErr: AdapterError = { kind: "failed", message: "build produced no candidate" };
  let inputTokens = 0;
  let outputTokens = 0;
  let costUsd = 0;
  for (let i = 1; i <= attempts; i++) {
    if (attempts > 1) ctx.emit(`  Tournament candidate ${i}/${attempts}...`);
    const cand = await runSingleCandidate(state, ctx, b, attempts > 1);
    if (!cand.ok) {
      lastErr = cand.error;
      continue;
    }
    clones.push(cand.value.dir);
    inputTokens += cand.value.inputTokens;
    outputTokens += cand.value.outputTokens;
    costUsd += cand.value.costUsd;
    winner = cand.value;
    if (cand.value.passed) break;
  }
  return winner ? ok({ winner, usage: { inputTokens, outputTokens, costUsd } }) : err(lastErr);
}

/** Runs build in parallel DAG waves (when decomposed) or disposable tournament clone(s) via ADR-0011. */
async function runBuild(
  state: PipelineState,
  ctx: StageContext,
): Promise<Result<StageOutcome, AdapterError>> {
  const baseRes = await ctx.ports.git.headSha(ctx.repoRoot);
  if (!baseRes.ok) return baseRes;
  const [testCmd, goal, fastCmd] = await Promise.all([
    resolvePipelineTestCmd(state, ctx),
    composeBuildGoal(state, ctx),
    !ctx.opts.fastTestCmd
      ? (ctx.ports.intelligence?.selectFastTestCmd?.(ctx.repoRoot, state.baseBranch) ?? undefined)
      : undefined,
  ]);
  const dagOut = await tryRunFrontierDagBuild(state, ctx, baseRes.value, testCmd, goal, fastCmd);
  if (dagOut !== null) return dagOut;
  const clones: string[] = [];
  const buildCtx: BuildContext = { baseSha: baseRes.value, testCmd, goal, fastCmd };
  try {
    const attempts = resolveTeamPlan(state, ctx).attempts;
    const picked = await runTournamentCandidates(state, ctx, buildCtx, attempts, clones);
    if (!picked.ok) return picked;
    const done = picked.value.winner.alreadyDone;
    if (done && !(await branchHasChanges(state, ctx))) {
      // No diff means no PR. Fail with the reason (not "stuck") so a person can close the issue.
      return err({
        kind: "failed",
        message: `already done: the goal is already met on the base, so there is nothing to change (${done}). Close the issue if that is right.`,
      });
    }
    const { dir } = picked.value.winner;
    const msg = `build: ${state.goal}`;
    const applied = await ctx.ports.handoff.exportAndApply(ctx.repoRoot, baseRes.value, dir, msg);
    if (!applied.ok) return applied;
    return finishBuild(applied.value.applied, picked.value.usage, state, ctx);
  } finally {
    await Promise.all(clones.map((d) => ctx.ports.handoff.cleanup(d)));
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
