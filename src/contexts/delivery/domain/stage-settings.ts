/** Reads what the pipeline template sets for one stage. A flag on the command line comes first. */
import type { PipelineState, StageId } from "./pipeline-types";

const configOf = (state: PipelineState, stage: StageId): Readonly<Record<string, unknown>> =>
  state.stages.find((s) => s.id === stage)?.config ?? {};

/** A whole number above zero, or `fallback` when the template has no usable value. */
export function stageCount(
  state: PipelineState,
  stage: StageId,
  key: string,
  fallback: number,
): number {
  const n = configOf(state, stage)[key];
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : fallback;
}

/** The `--model` flag, an applied route (ADR-0014), the template's stage, then the team role. */
export function stageModel(
  state: PipelineState,
  stage: StageId,
  flag: string,
  roleModel: string | undefined,
): string {
  const raw = configOf(state, stage).model;
  const fromTemplate = typeof raw === "string" ? raw.trim() : "";
  const chosen = state.route ? roleModel || fromTemplate : fromTemplate || roleModel;
  return flag || chosen || "opus";
}
