/**
 * One round in which an agent adds tests to a finished change (ADR-0078, ADR-0085). It works in a clone,
 * and only added test lines land. Nothing here can fail a run or let a change merge.
 */
import type { PipelineState } from "../domain/pipeline-types";
import { stageModel, stageOff } from "../domain/stage-settings";
import { addUsage, type StageUsage } from "../domain/stage-usage";
import { type ChangeSize, couldMergeAlone, refuseGapPatch, roomRule } from "../domain/test-gaps";
import { spentToday } from "./pipeline-budget-gate";
import { budgetOf } from "./pipeline-run-budget";
import { resolveTeamPlan, type StageContext } from "./pipeline-stage-intake";
import { tryJsonObject } from "./pipeline-stage-pcc";

const ROUND_CAP_USD = 2;
const MIN_USD = 0.5;
const MAX_ITERATIONS = 3;
const MAX_MINUTES = 15;

/** What a round may spend, and what it starts from. */
export interface RoundBase {
  readonly head: string;
  readonly testCmd: string;
  readonly change: ChangeSize;
  readonly lockedTests: readonly string[];
  readonly capUsd: number;
}

export interface TestRound extends RoundBase {
  readonly goal: string;
  readonly commitMessage: string;
  /** Why the new tests, in a fresh copy of the change, are of no use, or null. */
  readonly useless: (copy: string, added: readonly string[]) => Promise<string | null>;
}

export interface RoundResult {
  readonly landed: boolean;
  readonly usage: StageUsage;
}

const artifact = (ctx: StageContext, name: string) =>
  `${ctx.repoRoot}/.claude/pipeline-artifacts/${name}`;

async function readArtifact(ctx: StageContext, name: string) {
  const raw = await ctx.ports.artifacts.read(artifact(ctx, name));
  return tryJsonObject(raw.ok ? raw.value : undefined);
}

/** Only a run that merges by itself gains from more tests, and each run gets one round of a kind. */
async function wantsRound(
  state: PipelineState,
  marker: string,
  ctx: StageContext,
): Promise<boolean> {
  const merges = state.stages.some((s) => s.id === "merge" && s.enabled);
  if (!merges || stageOff(state, "merge", "auto_merge")) return false;
  if (stageOff(state, "test", "close_gaps")) return false;
  if (state.lockedTestsReplaced || state.passedOnRerun) return false;
  return (await readArtifact(ctx, marker))?.runId !== state.runId;
}

/** The size of the whole change, or null when git cannot say. */
export async function sizeOf(state: PipelineState, ctx: StageContext): Promise<ChangeSize | null> {
  const { git } = ctx.ports;
  const files = await git.changedFiles?.(ctx.repoRoot, state.baseBranch);
  const lines = await git.changedLines?.(ctx.repoRoot, state.baseBranch);
  return files && typeof lines === "number" ? { files, lines } : null;
}

async function lockedTestsOf(ctx: StageContext): Promise<readonly string[]> {
  const tests = (await readArtifact(ctx, "acceptance-lock.json"))?.tests;
  const pathOf = (t: unknown) => (t as { path?: unknown } | null)?.path;
  return Array.isArray(tests) ? tests.map(pathOf).filter((p) => typeof p === "string") : [];
}

/** What a round starts from, or null when it would not help or may not be paid. */
export async function roundBase(
  state: PipelineState,
  testCmd: string,
  marker: string,
  ctx: StageContext,
): Promise<RoundBase | null> {
  if (!(await wantsRound(state, marker, ctx)) || (await spentToday(ctx))) return null;
  const { spent, limit } = budgetOf(state, ctx);
  const capUsd = Math.min(ROUND_CAP_USD, (limit - spent) / 2);
  const change = await sizeOf(state, ctx);
  if (capUsd < MIN_USD || !change || !couldMergeAlone(change)) return null;
  const head = await ctx.ports.git.headSha(ctx.repoRoot);
  if (!head.ok) return null;
  return { head: head.value, testCmd, change, lockedTests: await lockedTestsOf(ctx), capUsd };
}

/** Uses up this run's round of the kind that `marker` names. */
export async function useUpRound(state: PipelineState, marker: string, ctx: StageContext) {
  const seen = JSON.stringify({ runId: state.runId });
  await ctx.ports.artifacts.write(artifact(ctx, marker), `${seen}\n`);
}

async function uselessInCopy(dir: string, r: TestRound, ctx: StageContext): Promise<string | null> {
  const { handoff, git } = ctx.ports;
  const added = (await git.changedFiles?.(dir, r.head)) ?? [];
  if (added.length === 0) return "the agent added no test";
  const copy = await handoff.carryOver(ctx.repoRoot, r.head, dir, r.head);
  if (!copy.ok) return copy.error.message;
  try {
    await handoff.linkDependencies?.(ctx.repoRoot, copy.value);
    return await r.useless(copy.value, added);
  } finally {
    await handoff.cleanup(copy.value);
  }
}

async function land(dir: string, r: TestRound, ctx: StageContext): Promise<string | null> {
  const why = await uselessInCopy(dir, r, ctx);
  if (why) return why;
  const done = await ctx.ports.handoff.exportAndApply(
    ctx.repoRoot,
    r.head,
    dir,
    r.commitMessage,
    (files) => refuseGapPatch(files, r.change, r.lockedTests),
  );
  if (!done.ok) return done.error.message;
  return done.value.applied ? null : "the agent added no test";
}

async function buildTests(dir: string, state: PipelineState, r: TestRound, ctx: StageContext) {
  const role = resolveTeamPlan(state, ctx).roles.find((p) => p.role === "builder");
  const effort = ctx.opts.effort || role?.effort;
  return ctx.ports.loopRunner.runBuildLoop({
    repoDir: dir,
    goal: r.goal,
    testCmd: r.testCmd,
    maxIterations: MAX_ITERATIONS,
    maxMinutes: MAX_MINUTES,
    maxCostUsd: r.capUsd,
    model: stageModel(state, "build", ctx.opts.model, role?.model),
    ...(effort ? { effort } : {}),
    local: ctx.opts.noGithub,
    issueNumber: state.issueNumber,
    ...(r.lockedTests.length > 0 ? { lockedTests: r.lockedTests } : {}),
  });
}

export async function runTestRound(
  state: PipelineState,
  r: TestRound,
  ctx: StageContext,
): Promise<RoundResult> {
  const { handoff } = ctx.ports;
  const room = roomRule(r.change, r.lockedTests);
  if (!room) {
    ctx.emit(
      "  \u25cb No new tests: with them the change would be too large to merge without a person",
    );
    return { landed: false, usage: {} };
  }
  const clone = await handoff.prepare(ctx.repoRoot, r.head);
  if (!clone.ok) return { landed: false, usage: {} };
  try {
    await handoff.linkDependencies?.(ctx.repoRoot, clone.value);
    const built = await buildTests(clone.value, state, { ...r, goal: `${r.goal}\n\n${room}` }, ctx);
    const why = built.ok ? await land(clone.value, r, ctx) : built.error.message;
    if (why) ctx.emit(`  \u25cb The change goes on without new tests: ${why}`);
    const usage = addUsage((built.ok ? built.value : built.error.usage) ?? {}, {});
    return { landed: why === null, usage };
  } finally {
    await handoff.cleanup(clone.value);
  }
}
