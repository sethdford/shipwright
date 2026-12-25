import { err, ok, type Result } from "../../../shared/kernel/result";
import type { PipelineState } from "../domain/pipeline-types";
import type { StageFailure } from "../domain/stage-usage";
import type { StageContext } from "./pipeline-stage-intake";

/** The tests that a person keeps apart: no engineer sees them, and the whole change has to pass them. */
export async function passesHiddenTests(
  state: PipelineState,
  ctx: StageContext,
): Promise<Result<void, StageFailure>> {
  const issue = state.issueNumber || state.runId;
  const seen = await ctx.ports.intelligence?.verifyHiddenHoldouts?.(ctx.repoRoot, issue);
  if (!seen) return ok(undefined);
  ctx.emit(`  Hidden tests ${seen.passed ? "passed" : "failed"} (${seen.totalCases} files)`);
  return seen.passed ? ok(undefined) : err({ kind: "failed", message: "the hidden tests failed" });
}
