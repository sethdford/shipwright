/**
 * A reviewer can say that the locked acceptance tests are right but let a wrong version pass. The builder
 * may not touch them, so a test writer gets one round to add a test beside them (ADR-0085).
 */
import type { PipelineState } from "../domain/pipeline-types";
import { namedGapGoal } from "../domain/test-gaps";
import type { StageContext } from "./pipeline-stage-intake";
import { TEST_TIMEOUT_MS } from "./pipeline-stage-test";
import { resolvePipelineTestCmd } from "./pipeline-test-cmd";
import { type RoundResult, roundBase, runTestRound, useUpRound } from "./pipeline-test-round";

const MARKER = "review-gaps.json";

async function failsOnChange(
  copy: string,
  testCmd: string,
  ctx: StageContext,
): Promise<string | null> {
  const res = await ctx.ports.commands.run(testCmd, copy, TEST_TIMEOUT_MS);
  return res.ok && res.value.passed ? null : "the tests do not pass with the new ones";
}

/** Asks for tests that close the named gaps. No round, or none that helped, is `landed: false`. */
export async function closeNamedGaps(
  state: PipelineState,
  gaps: readonly string[],
  ctx: StageContext,
): Promise<RoundResult> {
  const none: RoundResult = { landed: false, usage: {} };
  // With tests that failed before the change, a run of all tests says nothing about the new ones.
  if (gaps.length === 0 || state.oldFailures?.length) return none;
  const testCmd = await resolvePipelineTestCmd(state, ctx);
  const base = testCmd.trim() ? await roundBase(state, testCmd, MARKER, ctx) : null;
  if (!base) return none;
  await useUpRound(state, MARKER, ctx);
  ctx.emit(
    `  The review names ${gaps.length} gap(s) in the locked tests; a test writer gets one round`,
  );
  const round = {
    ...base,
    goal: namedGapGoal([state.goal, state.issueBody].filter(Boolean).join("\n\n"), gaps),
    commitMessage: "test: close gaps that the review named",
    useless: (copy: string) => failsOnChange(copy, testCmd, ctx),
  };
  return runTestRound(state, round, ctx);
}
