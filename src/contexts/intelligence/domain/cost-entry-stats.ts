/** Pure F1 per-entry cost stats shared by the `cost show` text and JSON output. */
import type { CostRecord } from "./cost";

export interface CostEntryStats {
  readonly avgCostUsd: number;
  readonly maxCostUsd: number;
}

/** Average and highest single cost, 4 decimals; both 0 when there are no entries. */
export function costEntryStats(
  entries: readonly CostRecord[],
  totalCostUsd: number,
): CostEntryStats {
  const avg = entries.length > 0 ? totalCostUsd / entries.length : 0;
  const max = entries.reduce((m, e) => Math.max(e.costUsd, m), 0);
  return { avgCostUsd: Number(avg.toFixed(4)), maxCostUsd: Number(max.toFixed(4)) };
}

/** The SPENDING lines for the text dashboard, in dollars rounded to cents. */
export function renderCostEntryStatsLines(stats: CostEntryStats): string[] {
  return [
    `    Avg per entry:  $${stats.avgCostUsd.toFixed(2)}`,
    `    Highest entry:  $${stats.maxCostUsd.toFixed(2)}`,
  ];
}
