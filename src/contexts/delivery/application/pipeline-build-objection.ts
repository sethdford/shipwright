/** One more build after the engineer objected to a locked acceptance test (ADR-0058). */
import { ok } from "../../../shared/kernel/result";
import type { PipelineState } from "../domain/pipeline-types";
import { addUsage, alsoSpent } from "../domain/stage-usage";
import { branchHasChanges } from "./pipeline-empty-build";
import { type PreparedAcceptance, prepareAcceptance } from "./pipeline-stage-acceptance";
import type { StageContext, StageResult } from "./pipeline-stage-intake";

type Build = (locked: PreparedAcceptance) => Promise<StageResult>;

/** Keeps in the run's state that its tests were replaced: the merge stage then waits for a person. */
function noteReplaced(built: StageResult, replaced: string): StageResult {
  if (!built.ok || !replaced) return built;
  const updates = { ...built.value.updates, lockedTestsReplaced: replaced };
  return ok({ ...built.value, updates });
}

/** What the reader needs: new tests must fail first, so nothing of the change may be on the branch. */
async function mayBeHeard(
  locked: PreparedAcceptance,
  state: PipelineState,
  ctx: StageContext,
): Promise<boolean> {
  return !locked.replaced && !(await branchHasChanges(state, ctx, locked.tests));
}

/**
 * Builds. When the build ends on an objection to a locked test, an independent reader decides about the
 * tests, and one more build gets either new tests or the reader's reasons. A second objection fails it.
 */
export async function buildWithObjection(
  state: PipelineState,
  ctx: StageContext,
  testCmd: string,
  locked: PreparedAcceptance,
  build: Build,
): Promise<StageResult> {
  const first = await build(locked);
  const objection = first.ok ? undefined : first.error.objection;
  if (first.ok || !objection || !(await mayBeHeard(locked, state, ctx))) {
    return noteReplaced(first, locked.replaced);
  }
  ctx.emit(`  The engineer objects to a locked acceptance test: ${objection.slice(0, 500)}`);
  const decided = await prepareAcceptance(state, ctx, testCmd, objection);
  const spent = first.error.usage ?? {};
  if (!decided.ok) return alsoSpent(decided, spent);
  const again = await build(decided.value);
  return noteReplaced(
    alsoSpent(again, addUsage(spent, decided.value.usage)),
    decided.value.replaced,
  );
}
