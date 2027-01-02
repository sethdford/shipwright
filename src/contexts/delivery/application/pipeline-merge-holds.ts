/** What makes a green and approved change wait for a person, apart from its receipt: it may only refuse. */

import { newReach } from "../domain/change-reach";
import type { CountedSize } from "../domain/change-size";
import { changeKind, historyOf, rightMissing } from "../domain/merge-right";
import type { PipelineState } from "../domain/pipeline-types";
import type { StageContext } from "./pipeline-stage-intake";

const repoOf = (prUrl: string | undefined): string =>
  /^https:\/\/[^/]+\/([^/]+\/[^/]+)\/pull\/\d+/.exec(prUrl ?? "")?.[1] ?? "";

interface Change {
  readonly filesChanged: readonly string[];
  readonly size: CountedSize;
}

/**
 * Why changes of this kind have not earned the right to merge alone, or "" (ADR-0108). A record that can't be read
 * counts as a reason.
 */
async function rightDoubt(
  prUrl: string | undefined,
  change: Change,
  ctx: StageContext,
): Promise<string> {
  const { mergeRecord, now } = ctx.ports;
  if (!mergeRecord) return "";
  try {
    const text = await mergeRecord.read();
    const history = text === null ? null : historyOf(text, repoOf(prUrl));
    if (history) return rightMissing(changeKind(change.filesChanged, change.size), history, now());
  } catch {
    return "the record of earlier merges can't be read";
  }
  if (mergeRecord.required) return "there is no record of what became of earlier merges";
  ctx.emit("  No record follows this repository's merges, so none of them can take the right away");
  return "";
}

/** Every reason of these at once, so that a person reads them all. */
export async function holdsOf(
  state: PipelineState,
  change: Change,
  diff: string,
  ctx: StageContext,
): Promise<readonly string[]> {
  const merged = await ctx.ports.baseMerge?.holdsResolvedConflict(ctx.repoRoot, state.baseBranch);
  const conflict = `an agent resolved a conflict with ${state.baseBranch} in this change`;
  const doubt = await rightDoubt(state.prUrl, change, ctx);
  return [...(merged ? [conflict] : []), ...(doubt ? [doubt] : []), ...newReach(diff)];
}
