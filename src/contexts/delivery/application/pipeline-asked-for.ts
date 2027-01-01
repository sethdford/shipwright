/**
 * Sends a change back once when it does something that nobody asked for (ADR-0105). If such a part is still
 * there after that, a person decides: a working fix is never lost over it.
 */
import { err, ok, type Result } from "../../../shared/kernel/result";
import {
  type AskedFor,
  askedForSection,
  judgeChangeMap,
  unaskedFailure,
} from "../domain/asked-for";
import type { PipelineState } from "../domain/pipeline-types";
import type { StageFailure } from "../domain/stage-usage";
import type { StageContext } from "./pipeline-stage-intake";
import { roundIsUsed, useUpRound } from "./pipeline-test-round";

const MARKER = "asked-for.json";

/** Only people ask: the plan and the definition of done are an agent's reading of them. */
const requestOf = (state: PipelineState): string =>
  [state.goal, state.issueBody, ...(state.personNotes ?? [])].filter(Boolean).join("\n");

async function judge(state: PipelineState, ctx: StageContext): Promise<AskedFor> {
  const [report, diff] = await Promise.all([
    ctx.ports.artifacts.read(`${ctx.repoRoot}/.claude/pipeline-artifacts/review.md`),
    ctx.ports.git.diffText?.(ctx.repoRoot, state.baseBranch),
  ]);
  return judgeChangeMap(report.ok ? report.value : "", requestOf(state), diff ?? "");
}

/** What nobody asked for and is still in the change, or the one refusal that a run gets for it. */
export async function refuseUnaskedOnce(
  state: PipelineState,
  ctx: StageContext,
): Promise<Result<string, StageFailure>> {
  const { unasked } = await judge(state, ctx);
  if (unasked.length === 0) return ok("");
  if (await roundIsUsed(state, MARKER, ctx)) {
    ctx.emit(`  \u26a0 Nobody asked for this, so a person decides: ${unasked.join("; ")}`);
    return ok(unasked.join(" | "));
  }
  await useUpRound(state, MARKER, ctx);
  return err({ kind: "failed", message: unaskedFailure(unasked) });
}

/** The part of the pull request's text about it, or "". */
export const askedForNote = async (state: PipelineState, ctx: StageContext): Promise<string> =>
  askedForSection(await judge(state, ctx));
