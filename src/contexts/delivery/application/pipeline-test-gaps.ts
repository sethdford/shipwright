/**
 * The end of the `test` stage (ADR-0078): when the tests would miss the merge rule's bar for wrong
 * versions, an agent gets one round to add tests. Nothing here can fail a run or let a change merge.
 */
import { ok } from "../../../shared/kernel/result";
import type { MutantSpec } from "../../quality";
import type { PipelineState } from "../domain/pipeline-types";
import { MAX_DIFF_CHARS } from "../domain/proof-receipt";
import { stageModel, stageOff } from "../domain/stage-settings";
import { addUsage, alsoSpent, type StageUsage } from "../domain/stage-usage";
import { type ChangeSize, couldMergeAlone, gapGoal, refuseGapPatch } from "../domain/test-gaps";
import { spentToday } from "./pipeline-budget-gate";
import { countClosedGaps, findTestGaps } from "./pipeline-merge-mutation";
import { budgetOf } from "./pipeline-run-budget";
import { resolveTeamPlan, type StageContext, type StageResult } from "./pipeline-stage-intake";
import { tryJsonObject } from "./pipeline-stage-pcc";
import { runTest } from "./pipeline-stage-test";

const ROUND_CAP_USD = 2;
const MIN_USD = 0.5;
const MAX_ITERATIONS = 3;
const MAX_MINUTES = 15;

interface Round {
  readonly head: string;
  readonly testCmd: string;
  readonly change: ChangeSize;
  readonly lockedTests: readonly string[];
  readonly gaps: readonly MutantSpec[];
  readonly capUsd: number;
}

interface Closed {
  readonly landed: boolean;
  readonly usage: StageUsage;
}

const artifact = (ctx: StageContext, name: string) =>
  `${ctx.repoRoot}/.claude/pipeline-artifacts/${name}`;

async function readArtifact(ctx: StageContext, name: string) {
  const raw = await ctx.ports.artifacts.read(artifact(ctx, name));
  return tryJsonObject(raw.ok ? raw.value : undefined);
}

/** Only a run that merges by itself gains from a better score, and each run gets one round. */
async function wantsRound(state: PipelineState, ctx: StageContext): Promise<boolean> {
  const merges = state.stages.some((s) => s.id === "merge" && s.enabled);
  if (!merges || stageOff(state, "merge", "auto_merge")) return false;
  if (stageOff(state, "test", "close_gaps")) return false;
  if (state.lockedTestsReplaced || state.passedOnRerun) return false;
  return (await readArtifact(ctx, "test-gaps.json"))?.runId !== state.runId;
}

async function sizeOf(state: PipelineState, ctx: StageContext): Promise<ChangeSize | null> {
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

/** Looks for gaps, or null when a round would not help or may not be paid. */
async function planRound(
  state: PipelineState,
  testCmd: string,
  ctx: StageContext,
): Promise<Round | null> {
  if (!(await wantsRound(state, ctx)) || (await spentToday(ctx))) return null;
  const { spent, limit } = budgetOf(state, ctx);
  const capUsd = Math.min(ROUND_CAP_USD, (limit - spent) / 2);
  const change = await sizeOf(state, ctx);
  if (capUsd < MIN_USD || !change || !couldMergeAlone(change)) return null;
  const diff = (await ctx.ports.git.diffText?.(ctx.repoRoot, state.baseBranch)) ?? "";
  const head = await ctx.ports.git.headSha(ctx.repoRoot);
  if (!diff || diff.length >= MAX_DIFF_CHARS || !head.ok) return null;
  const seen = JSON.stringify({ runId: state.runId });
  await ctx.ports.artifacts.write(artifact(ctx, "test-gaps.json"), `${seen}\n`);
  const gaps = await findTestGaps(head.value, change.files, diff, testCmd, ctx);
  if (gaps.length === 0) return null;
  const lockedTests = await lockedTestsOf(ctx);
  return { head: head.value, testCmd, change, lockedTests, gaps, capUsd };
}

/** Why the agent's tests are of no use, or null when they catch wrong versions that nothing caught. */
async function useless(dir: string, r: Round, ctx: StageContext): Promise<string | null> {
  const { handoff, git } = ctx.ports;
  if (!(await git.changedFiles?.(dir, r.head))?.length) return "the agent added no test";
  const copy = await handoff.carryOver(ctx.repoRoot, r.head, dir, r.head);
  if (!copy.ok) return copy.error.message;
  try {
    await handoff.linkDependencies?.(ctx.repoRoot, copy.value);
    const closed = await countClosedGaps(copy.value, r.gaps, r.testCmd, ctx);
    if (closed === 0) return "the new tests catch none of the wrong versions";
    ctx.emit(`  The new tests catch ${closed} of ${r.gaps.length} wrong version(s)`);
    return null;
  } finally {
    await handoff.cleanup(copy.value);
  }
}

async function land(dir: string, r: Round, ctx: StageContext): Promise<string | null> {
  const why = await useless(dir, r, ctx);
  if (why) return why;
  const done = await ctx.ports.handoff.exportAndApply(
    ctx.repoRoot,
    r.head,
    dir,
    "test: catch wrong versions of the change",
    (files) => refuseGapPatch(files, r.change, r.lockedTests),
  );
  if (!done.ok) return done.error.message;
  return done.value.applied ? null : "the agent added no test";
}

async function buildTests(dir: string, state: PipelineState, r: Round, ctx: StageContext) {
  const role = resolveTeamPlan(state, ctx).roles.find((p) => p.role === "builder");
  const effort = ctx.opts.effort || role?.effort;
  return ctx.ports.loopRunner.runBuildLoop({
    repoDir: dir,
    goal: gapGoal([state.goal, state.issueBody].filter(Boolean).join("\n\n"), r.gaps),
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

async function runRound(state: PipelineState, r: Round, ctx: StageContext): Promise<Closed> {
  const { handoff } = ctx.ports;
  ctx.emit(
    `  The tests miss ${r.gaps.length} wrong version(s); an agent gets one round to add tests`,
  );
  const clone = await handoff.prepare(ctx.repoRoot, r.head);
  if (!clone.ok) return { landed: false, usage: {} };
  try {
    await handoff.linkDependencies?.(ctx.repoRoot, clone.value);
    const built = await buildTests(clone.value, state, r, ctx);
    const why = built.ok ? await land(clone.value, r, ctx) : built.error.message;
    if (why) ctx.emit(`  \u25cb The change goes on without new tests: ${why}`);
    const usage = addUsage((built.ok ? built.value : built.error.usage) ?? {}, {});
    return { landed: why === null, usage };
  } finally {
    await handoff.cleanup(clone.value);
  }
}

/** The `test` stage. When new tests landed, everything is tested again as it is now. */
export async function runTestAndCloseGaps(
  state: PipelineState,
  ctx: StageContext,
): Promise<StageResult> {
  const tested = await runTest(state, ctx);
  if (!tested.ok || tested.value.updates?.oldFailures?.length) return tested;
  const round = await planRound(state, tested.value.updates?.lastTestCommand ?? "", ctx);
  if (!round) return tested;
  const { landed, usage } = await runRound(state, round, ctx);
  return alsoSpent(landed ? await runTest(state, ctx) : ok(tested.value), usage);
}
