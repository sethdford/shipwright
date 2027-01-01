/**
 * The end of the `test` stage (ADR-0078): when the tests would miss the merge rule's bar for wrong
 * versions, an agent gets one round to add tests. Nothing here can fail a run or let a change merge.
 */
import { ok } from "../../../shared/kernel/result";
import type { MutantSpec } from "../../quality";
import { notGenerated } from "../domain/change-size";
import type { PipelineState } from "../domain/pipeline-types";
import { MAX_DIFF_CHARS } from "../domain/proof-receipt";
import { alsoSpent } from "../domain/stage-usage";
import { gapGoal } from "../domain/test-gaps";
import { countClosedGaps, findTestGaps } from "./pipeline-merge-mutation";
import type { StageContext, StageResult } from "./pipeline-stage-intake";
import { runTest } from "./pipeline-stage-test";
import { roundBase, runTestRound, type TestRound, useUpRound } from "./pipeline-test-round";

const MARKER = "test-gaps.json";

/** Why the agent's tests are of no use, or null when they catch wrong versions that nothing caught. */
async function catchesNone(
  copy: Parameters<typeof countClosedGaps>[0],
  gaps: readonly MutantSpec[],
  testCmd: string,
  ctx: StageContext,
): Promise<string | null> {
  const closed = await countClosedGaps(copy, gaps, testCmd, ctx);
  if (closed === 0) return "the new tests catch none of the wrong versions";
  ctx.emit(`  The new tests catch ${closed} of ${gaps.length} wrong version(s)`);
  return null;
}

/** Looks for gaps, or null when a round would not help or may not be paid. */
async function planRound(
  state: PipelineState,
  testCmd: string,
  ctx: StageContext,
): Promise<TestRound | null> {
  const base = await roundBase(state, testCmd, MARKER, ctx);
  if (!base) return null;
  const diff = (await ctx.ports.git.diffText?.(ctx.repoRoot, state.baseBranch)) ?? "";
  if (!diff || diff.length >= MAX_DIFF_CHARS) return null;
  await useUpRound(state, MARKER, ctx);
  const files = notGenerated(base.change.touched, base.change);
  const gaps = await findTestGaps(base.head, files, diff, testCmd, ctx);
  if (gaps.length === 0) return null;
  ctx.emit(
    `  The tests miss ${gaps.length} wrong version(s); an agent gets one round to add tests`,
  );
  return {
    ...base,
    goal: gapGoal([state.goal, state.issueBody].filter(Boolean).join("\n\n"), gaps),
    commitMessage: "test: catch wrong versions of the change",
    useless: (clone, added) =>
      catchesNone({ clone, files: [...base.change.touched, ...added] }, gaps, testCmd, ctx),
  };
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
  const { landed, usage } = await runTestRound(state, round, ctx);
  return alsoSpent(landed ? await runTest(state, ctx) : ok(tested.value), usage);
}
