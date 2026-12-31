import type { AgentFailure, TaskOutcome } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import { extractChecklistFromPlan, extractDodFromPlan } from "../domain/pipeline-machine";
import type { PipelineState, StageId } from "../domain/pipeline-types";
import { stageModel } from "../domain/stage-settings";
import {
  addUsage,
  agentFailed,
  alsoSpent,
  refusedAgain,
  type StageFailure,
  type StageUsage,
  stoppedAtLimit,
} from "../domain/stage-usage";
import { PLANNING_MAX_TURNS } from "../domain/team-planner";
import { buildWithObjection } from "./pipeline-build-objection";
import { type BuildContext, buildLoopRequest, createBuildContext } from "./pipeline-build-request";
import { branchHasChanges, finishBuild } from "./pipeline-empty-build";
import { keepBuildEvidence } from "./pipeline-evidence";
import { formatCandidate } from "./pipeline-format";
import { buildSubtasksFirst } from "./pipeline-frontier-build";
import { passesHiddenTests } from "./pipeline-hidden-tests";
import { describeRepair } from "./pipeline-lessons";
import type { PreparedAcceptance } from "./pipeline-stage-acceptance";
import {
  loadGroundingContext,
  loadPlanGrounding,
  resolveTeamPlan,
  runIntake,
  type StageContext,
  type StageOutcome,
  type StageResult,
} from "./pipeline-stage-intake";
import { compareWithBase } from "./pipeline-stage-test";
import { resolveBaseConflict } from "./pipeline-steward-rounds";
import { resolvePipelineTestCmd } from "./pipeline-test-cmd";
import { acceptanceFor, besideTests } from "./pipeline-tests-early";
import { buildThin, isThin, refusalFor } from "./pipeline-thin-build";
import { BUILDER_TOOLS } from "./prompts";

export type { StageContext, StageOutcome };

/** The builder does what the plan says, so a full check in the plan is run in a sandbox where it fails (ADR-0092). */
const PLAN_PROMPT = [
  "Create a concise implementation plan with a Task Checklist and Definition of Done.",
  "Both hold only what the builder can check in a shell without network, browser or open ports: the behaviour asked for, the tests of the changed parts by name, and quick checks such as types and lint. Leave out the whole test suite and the full CI check, also where the repository's guide asks for them: the run tests the change after the builder, and CI checks the pull request.",
].join("\n");

const AGENT_TIMEOUT_MS = 600_000;
const CANDIDATE_TEST_TIMEOUT_MS = 1_800_000;

function buildDataEnvelope(state: PipelineState, extras: readonly string[]): string {
  const sections = [`Goal: ${state.goal}`];
  if (state.issueBody.trim()) sections.push(`Issue Details:\n${state.issueBody.trim()}`);
  for (const x of extras) if (x.trim()) sections.push(x.trim());
  return sections.join("\n\n");
}

/** The caps for a plan or design agent. A role's own turn limit wins over the default. */
export function planningLimits(role?: { readonly maxTurns?: number }) {
  return {
    maxTurns: role?.maxTurns ?? PLANNING_MAX_TURNS,
    maxBudgetUsd: 2,
    timeoutMs: AGENT_TIMEOUT_MS,
  };
}

/** What a planning agent wrote. One that ran into its limit wrote nothing usable: the run goes on without. */
function planned(task: Result<TaskOutcome, AgentFailure>, what: string, ctx: StageContext) {
  if (task.ok) return ok({ text: task.value.summary.trim(), usage: task.value.usage });
  if (!stoppedAtLimit(task.error.kind) && task.error.kind !== "truncated")
    return agentFailed(task.error);
  ctx.emit(`  ⚠ No ${what}: ${task.error.message}. Going on with the goal alone.`);
  return ok({ text: "", usage: task.error.usage });
}

async function runPlan(state: PipelineState, ctx: StageContext): Promise<StageResult> {
  const role = resolveTeamPlan(state, ctx).roles.find((r) => r.role === "planner");
  const grounding = await loadPlanGrounding(state, ctx);
  const task = await ctx.ports.agent.runTask({
    prompt: PLAN_PROMPT,
    data: buildDataEnvelope(state, [grounding.text]),
    cwd: ctx.repoRoot,
    model: stageModel(state, "plan", ctx.opts.model, role?.model),
    effort: role?.effort ?? "high",
    allowedTools: [...(role?.allowedTools ?? ["Read", "Glob", "Grep"])],
    ...planningLimits(role),
  });
  const plan = planned(task, "plan", ctx);
  if (!plan.ok) return alsoSpent(plan, grounding.usage);
  const planMd =
    plan.value.text || `# Implementation Plan\n\n## Task Checklist\n- [ ] ${state.goal}\n`;
  const artDir = `${ctx.repoRoot}/.claude/pipeline-artifacts`;
  const checklist = extractChecklistFromPlan(planMd);
  await Promise.all([
    ctx.ports.artifacts.write(`${artDir}/plan.md`, `${planMd}\n`),
    ctx.ports.artifacts.write(`${artDir}/dod.md`, extractDodFromPlan(planMd)),
    ctx.ports.artifacts.write(`${ctx.repoRoot}/.claude/pipeline-tasks.md`, checklist),
    ctx.ports.artifacts.write(`${ctx.repoRoot}/.claude/tasks.md`, checklist),
  ]);
  return ok(addUsage(plan.value.usage, grounding.usage));
}

async function runDesign(state: PipelineState, ctx: StageContext): Promise<StageResult> {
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
    model: stageModel(state, "design", ctx.opts.model, role?.model),
    effort: role?.effort ?? "high",
    allowedTools: [...(role?.allowedTools ?? ["Read", "Glob", "Grep"])],
    ...planningLimits(role),
  });
  const written = planned(task, "design", ctx);
  if (!written.ok) return written;
  const design = written.value.text || `# Architecture Design\n\n${state.goal}`;
  await ctx.ports.artifacts.write(`${artDir}/design.md`, `${design}\n`);
  return ok(addUsage(written.value.usage, {}));
}

interface CandidateAttempt {
  readonly dir: string;
  readonly passed: boolean;
  readonly usage: StageUsage;
  readonly output: string;
  /** Set when the loop accepted ALREADY_DONE: the goal was met on the base with no change. */
  readonly alreadyDone?: string;
}

async function buildIn(clone: string, state: PipelineState, ctx: StageContext, b: BuildContext) {
  if (isThin(state)) {
    ctx.emit("  One agent works on the task in a fresh clone");
    return buildThin(state, ctx, clone, b);
  }
  const req = await buildLoopRequest(state, ctx, clone, b);
  ctx.emit("  Starting the build loop in a fresh clone");
  return ctx.ports.loopRunner.runBuildLoop(req);
}

async function runSingleCandidate(
  state: PipelineState,
  ctx: StageContext,
  b: BuildContext,
  verifyInsideClone: boolean,
): Promise<Result<CandidateAttempt, StageFailure>> {
  const cloneRes = await ctx.ports.handoff.prepare(ctx.repoRoot, b.baseSha);
  if (!cloneRes.ok) return cloneRes;
  // The agent and its test gate run in this clone, and it has no packages of its own.
  await ctx.ports.handoff.linkDependencies?.(ctx.repoRoot, cloneRes.value);
  const built = await buildIn(cloneRes.value, state, ctx, b);
  ctx.emit(`  Build ${built.ok ? "finished" : "failed"}; judging its patch`);
  if (!built.ok) {
    await ctx.ports.handoff.cleanup(cloneRes.value);
    return built;
  }
  await formatCandidate(ctx, cloneRes.value, b.baseSha);
  let passed = true;
  if (verifyInsideClone && b.testCmd.trim()) {
    const t = await ctx.ports.commands.run(b.testCmd, cloneRes.value, CANDIDATE_TEST_TIMEOUT_MS);
    passed =
      t.ok &&
      (t.value.passed || (await compareWithBase(state, ctx, b.testCmd, t.value)).old.length > 0);
  }
  const done = /✓ ALREADY_DONE accepted on iteration \d+: ([^\n]+)/.exec(built.value.output);
  return ok({
    dir: cloneRes.value,
    passed,
    ...(done?.[1] ? { alreadyDone: done[1].trim() } : {}),
    usage: addUsage(built.value, {}),
    output: built.value.output,
  });
}

async function runTournamentCandidates(
  state: PipelineState,
  ctx: StageContext,
  b: BuildContext,
  attempts: number,
  clones: string[],
): Promise<
  Result<{ readonly winner: CandidateAttempt; readonly usage: StageUsage }, StageFailure>
> {
  let winner: CandidateAttempt | null = null;
  let lastErr: StageFailure = { kind: "failed", message: "build produced no candidate" };
  let usage: StageUsage = {};
  for (let i = 1; i <= attempts; i++) {
    if (attempts > 1) ctx.emit(`  Tournament candidate ${i}/${attempts}...`);
    const cand = await runSingleCandidate(state, ctx, b, attempts > 1);
    if (!cand.ok) {
      lastErr = cand.error;
      usage = addUsage(usage, cand.error.usage ?? {});
      if (refusedAgain(cand.error.agentFailure)) break; // the next candidate would be refused too
      continue;
    }
    clones.push(cand.value.dir);
    usage = addUsage(usage, cand.value.usage);
    winner = cand.value;
    if (cand.value.passed) break;
  }
  return winner ? ok({ winner, usage }) : err({ ...lastErr, usage });
}

/** Brings the winning clone's patch to the branch, or says why there is nothing to bring. */
async function applyWinner(
  state: PipelineState,
  ctx: StageContext,
  b: BuildContext,
  winner: CandidateAttempt,
): Promise<StageResult> {
  const { dir, alreadyDone: done } = winner;
  if (done && !(await branchHasChanges(state, ctx, b.lockedTests))) {
    // No diff means no PR. The advice comes first: every reader cuts the reason off somewhere.
    return err({
      kind: "failed",
      message: `already done: close the issue if that is right. The goal is already met on the base: ${done}`,
    });
  }
  const msg = `build: ${state.goal}`;
  const refuse = refusalFor(state);
  const { handoff } = ctx.ports;
  const applied = await handoff.exportAndApply(ctx.repoRoot, b.baseSha, dir, msg, refuse);
  if (!applied.ok) return applied;
  ctx.emit(`  Patch ${applied.value.applied ? "applied to the branch" : "was empty"}`);
  for (const path of applied.value.leftOut ?? [])
    ctx.emit(`  ⚠ Left out ${path}: only a person changes decision records`);
  if (applied.value.applied) await keepBuildEvidence(state, winner.output, ctx);
  const updates = applied.value.applied
    ? await describeRepair(state, ctx, b.baseSha, winner.output)
    : {};
  return finishBuild(applied.value.applied, { updates }, state, ctx, b.lockedTests);
}

/** Locks the acceptance tests (ADR-0015), then builds on the commit that holds them. */
async function runBuild(state: PipelineState, ctx: StageContext): Promise<StageResult> {
  const caughtUp = await resolveBaseConflict(state, ctx);
  const testCmd = await resolvePipelineTestCmd(state, ctx);
  const locked = await acceptanceFor(state, ctx, testCmd);
  if (!locked.ok) return locked;
  const built = await buildWithObjection(state, ctx, testCmd, locked.value, (tests) =>
    buildOnLock(state, ctx, testCmd, tests),
  );
  return alsoSpent(built, addUsage(locked.value.usage, caughtUp));
}

/** Builds the subtasks first, if there are any, and then the whole goal in a clone of its own. */
async function buildOnLock(
  state: PipelineState,
  ctx: StageContext,
  testCmd: string,
  locked: PreparedAcceptance,
): Promise<StageResult> {
  const baseRes = await ctx.ports.git.headSha(ctx.repoRoot);
  if (!baseRes.ok) return baseRes;
  const whole = await createBuildContext(state, ctx, baseRes.value, testCmd, locked);
  const prepared = await buildSubtasksFirst(state, ctx, whole);
  if (!prepared.ok) return prepared;
  const { build, costUsd } = prepared.value;
  const spent: PipelineState = { ...state, costUsd: state.costUsd + costUsd };
  return alsoSpent(await buildWhole(spent, ctx, build), { costUsd });
}

async function buildWhole(
  state: PipelineState,
  ctx: StageContext,
  build: BuildContext,
): Promise<StageResult> {
  const clones: string[] = [];
  try {
    const attempts = isThin(state) ? 1 : resolveTeamPlan(state, ctx).attempts;
    const picked = await runTournamentCandidates(state, ctx, build, attempts, clones);
    if (!picked.ok) return picked;
    const { winner, usage } = picked.value;
    const applied = await applyWinner(state, ctx, build, winner);
    const hidden = applied.ok ? await passesHiddenTests(state, ctx) : applied;
    return alsoSpent(hidden.ok ? applied : hidden, usage);
  } finally {
    await Promise.all(clones.map((d) => ctx.ports.handoff.cleanup(d)));
  }
}

export async function runCoreStage(
  stage: StageId,
  state: PipelineState,
  ctx: StageContext,
): Promise<StageResult | null> {
  if (stage === "intake") return runIntake(state, ctx);
  if (stage === "plan") return besideTests(state, ctx, () => runPlan(state, ctx));
  if (stage === "design") return runDesign(state, ctx);
  if (stage === "build") return runBuild(state, ctx);
  return null;
}

export { BUILDER_TOOLS };
