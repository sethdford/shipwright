/** Ended runs for tests, as the shared event log of GitHub runs tells them. */
import type { RunEvent } from "../shared/kernel/run-history";

export const DAY = 86_400;
/** 2026-12-30T00:00:00Z */
export const LAST_END = 1_798_588_800;

/** One run that ended `ago` hours before `LAST_END`; a stage is [name, minutes, dollars, model]. */
export function endedRun(
  ago: number,
  shipped: boolean,
  more: Readonly<Record<string, unknown>> = {},
  stages: readonly (readonly [string, number, number?, string?])[] = [["build", 10]],
): RunEvent {
  const ts_epoch = LAST_END - ago * 3600;
  const timeline = stages.map(([stage, minutes, cost_usd, model], i) => ({
    ...{ stage, seconds: minutes * 60, ok: shipped || i < stages.length - 1 },
    ...(cost_usd === undefined ? {} : { cost_usd }),
    ...(model ? { model } : {}),
  }));
  return {
    type: "pipeline.completed",
    ts: new Date(ts_epoch * 1000).toISOString(),
    ts_epoch,
    run_id: `run-${ago}`,
    issue: ago,
    duration_s: timeline.reduce((sum, s) => sum + s.seconds, 0),
    cost_usd: timeline.reduce((sum, s) => sum + (s.cost_usd ?? 0), 0),
    timeline,
    ...(shipped ? { outcome: "merged" } : { outcome: "failed", failed_stage: stages.at(-1)?.[0] }),
    ...more,
  };
}

/** `count` runs, the oldest first; `make` gets the position from 0. */
export const manyRuns = (count: number, make: (i: number, ago: number) => RunEvent) =>
  Array.from({ length: count }, (_, i) => make(i, count - i));
