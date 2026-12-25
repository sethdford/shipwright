import { expect, test } from "bun:test";
import type { CostRecord } from "./cost";
import { costTrend, renderCostTrendLine } from "./cost-trend";

const NOW = 1_800_000_000;
const DAY = 86_400;
const rec = (costUsd: number, ageDays: number): CostRecord =>
  ({ costUsd, tsEpoch: NOW - ageDays * DAY, model: "m", stage: "s", issue: "1" }) as CostRecord;

// 10-day period: first half is 7.5 days old, second half 2.5 days old.
test.each([
  ["AC-1: +25%", 4, 5, "increasing", 25, "↑ 25% (increasing)"],
  ["AC-1: -25%", 4, 3, "decreasing", -25, "↓ 25% (decreasing)"],
  ["AC-1: exactly +10%", 10, 11, "stable", 10, "→ stable"],
  ["AC-1: exactly -10%", 10, 9, "stable", -10, "→ stable"],
  ["AC-1: +5%", 20, 21, "stable", 5, "→ stable"],
  ["AC-2: zero first half, second half spends", 0, 3, "increasing", null, ""],
  ["AC-2: zero first half, no spending", 0, 0, "stable", null, ""],
] as const)("%s", (_n, first, second, direction, pct, line) => {
  const entries = [rec(first, 7.5), rec(second, 2.5)].filter((e) => e.costUsd > 0);
  const t = costTrend(entries, 10, NOW);
  expect(t.direction).toBe(direction);
  expect(t.pct).toBe(pct);
  const text = renderCostTrendLine(t);
  if (pct === null) expect(text).not.toContain("%");
  else expect(text).toContain(line);
});
