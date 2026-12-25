/** What the run history says about strategic cycles and about runs as a whole. */
import type { RunEvent } from "../../../shared/kernel/run-history";

export const cyclesIn = (events: readonly RunEvent[]): readonly RunEvent[] =>
  events.filter((e) => e.type === "strategic.cycle_complete");

export function lastCycleS(events: readonly RunEvent[]): number | null {
  const at = cyclesIn(events).at(-1)?.ts_epoch;
  return typeof at === "number" ? at : null;
}

export function successRate(events: readonly RunEvent[]): string {
  const runs = events.filter((e) => e.type === "pipeline.completed");
  if (runs.length === 0) return "unknown (no runs)";
  const succeeded = runs.filter((e) => e.result === "success").length;
  return `${Math.round((succeeded / runs.length) * 100)}%`;
}
