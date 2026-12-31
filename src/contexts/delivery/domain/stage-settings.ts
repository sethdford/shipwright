/** Reads what the pipeline template sets for one stage. A flag on the command line comes first. */
import type { PipelineState, PipelineTemplate, StageId } from "./pipeline-types";

/** Everything that the template sets for a stage. */
export const stageConfig = (
  state: PipelineState,
  stage: StageId,
): Readonly<Record<string, unknown>> => state.stages.find((s) => s.id === stage)?.config ?? {};

/** A whole number above zero, or `fallback` when the template has no usable value. */
export function stageCount(
  state: PipelineState,
  stage: StageId,
  key: string,
  fallback: number,
): number {
  const n = stageConfig(state, stage)[key];
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : fallback;
}

/** The `--model` flag, a trial, a fully applied route (ADR-0014), the template's stage, then the team role. */
export function stageModel(
  state: PipelineState,
  stage: StageId,
  flag: string,
  roleModel: string | undefined,
): string {
  const { trial } = state;
  if (!flag && trial?.arm === "other" && trial.stage === stage) return trial.model;
  const raw = stageConfig(state, stage).model;
  const fromTemplate = typeof raw === "string" ? raw.trim() : "";
  const routed = state.route !== undefined && !state.route.sizeOnly;
  const chosen = routed ? roleModel || fromTemplate : fromTemplate || roleModel;
  return flag || chosen || "opus";
}

/** True only when the template says exactly `true`. */
export const stageFlag = (state: PipelineState, stage: StageId, key: string): boolean =>
  stageConfig(state, stage)[key] === true;

/** True only when the template says exactly `false`. */
export const stageOff = (state: PipelineState, stage: StageId, key: string): boolean =>
  stageConfig(state, stage)[key] === false;

/** A text setting. Empty, or a placeholder such as `__HEALTH_URL__` that nobody filled in, is "". */
export function stageText(state: PipelineState, stage: StageId, key: string): string {
  const raw = stageConfig(state, stage)[key];
  const text = typeof raw === "string" ? raw.trim() : "";
  return /^__[A-Z_]+__$/.test(text) ? "" : text;
}

/** Every setting that the pipeline reads. One that is not listed here does nothing. */
const WORKING: Readonly<Record<string, readonly string[]>> = {
  defaults: ["test_cmd"],
  plan: ["model"],
  design: ["model"],
  build: ["model", "max_iterations", "max_minutes", "audit_agent", "thin"],
  test: ["coverage_min", "close_gaps"],
  review: ["model"],
  compound_quality: [
    "adversarial",
    "max_cycles",
    "model",
    "evidence_cmd",
    "ledger",
    "ai_app",
    "shadow",
    "locks",
  ],
  steward: [
    "model",
    "max_rounds",
    "max_iterations",
    "wait_timeout_s",
    "poll_interval_s",
    "recheck",
  ],
  merge: ["auto_merge"],
  validate: ["smoke_cmd", "health_url"],
  monitor: [
    "health_url",
    "duration_minutes",
    "error_threshold",
    "log_cmd",
    "log_pattern",
    "auto_rollback",
  ],
};

/** Settings of a template that nothing reads, such as `build.quality_gates`. */
export function unusedSettings(t: Pick<PipelineTemplate, "defaults" | "stages">): string[] {
  const unread = (section: string, config: Readonly<Record<string, unknown>>) =>
    Object.keys(config)
      .filter((key) => !WORKING[section]?.includes(key))
      .map((key) => `${section}.${key}`);
  const stages = t.stages.filter((s) => s.enabled).flatMap((s) => unread(s.id, s.config));
  return [...unread("defaults", t.defaults), ...stages];
}
