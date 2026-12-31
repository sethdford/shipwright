/** What each stage of a finished run took: the only trace of a GitHub run that later runs can learn from. */
import { armOf, parseTrial, TRIAL_FILE } from "../../../shared/kernel/model-trial";
import { toRunEvents } from "../../../shared/kernel/run-history";
import type { PipelineStartOptions, PipelineState, StageId } from "../domain/pipeline-types";
import { stageModel } from "../domain/stage-settings";
import type { PipelinePorts } from "../pipeline-ports";
import { STAGE_AGENT } from "./pipeline-proof-receipt";
import { resolveTeamPlan } from "./pipeline-stage-intake";

export interface TimelineEntry {
  readonly stage: string;
  readonly ok: boolean;
  readonly seconds?: number;
  readonly cost_usd?: number;
  /** Only for a stage in which an agent works. */
  readonly model?: string;
}

const isStageEnd = (type: string) => type === "stage.completed" || type === "stage.failed";
const cents = (usd: number) => Math.round(usd * 10_000) / 10_000;

/** The stages in the order in which they ended. A stage that was repaired and tried again is there twice. */
export async function timelineOf(
  state: PipelineState,
  opts: PipelineStartOptions,
  ports: PipelinePorts,
): Promise<readonly TimelineEntry[]> {
  const rows = await ports.durability.journal.read(state.runId);
  if (!rows.ok) return [];
  const { roles } = resolveTeamPlan(state, { opts });
  const modelOf = (stage: string): string | undefined => {
    const id = stage as StageId;
    const agent = STAGE_AGENT[id];
    if (!agent && id !== "steward" && id !== "compound_quality") return undefined;
    return stageModel(state, id, opts.model, roles.find((r) => r.role === agent)?.model);
  };
  const events = toRunEvents(
    rows.value.map(({ type, at, data }) => ({ run_id: state.runId, type, at, data })),
  );
  return events.flatMap((e) => {
    if (!isStageEnd(e.type) || !e.stage) return [];
    const model = modelOf(e.stage);
    return [
      {
        stage: e.stage,
        ok: e.type === "stage.completed",
        ...(e.duration_s === undefined ? {} : { seconds: e.duration_s }),
        ...(typeof e.stage_cost_usd === "number" ? { cost_usd: cents(e.stage_cost_usd) } : {}),
        ...(model ? { model } : {}),
      },
    ];
  });
}

/** Puts the run on one side of the trial that this repository has committed, if there is one. */
export async function joinTrial(
  state: PipelineState,
  opts: PipelineStartOptions,
  ports: PipelinePorts,
  repoRoot: string,
  emit: (line: string) => void,
): Promise<PipelineState> {
  const file = await ports.artifacts.read(`${repoRoot}/${TRIAL_FILE}`);
  if (!file.ok) return state;
  const trial = parseTrial(file.value);
  if (!trial.ok) {
    emit(`  ⚠ No trial: ${trial.error}`);
    return state;
  }
  const { id, stage, model } = trial.value;
  if (opts.model) {
    emit(`  ○ Not part of trial ${id}: --model decides the model of this run`);
    return state;
  }
  const arm = armOf(trial.value, state.runId);
  emit(`  ○ Trial ${id}: ${stage} uses ${arm === "other" ? model : "its usual model"}`);
  return { ...state, trial: { id, arm, stage, model } };
}
