import { expect, test } from "bun:test";
import type { CostStore } from "../ports";
import { runCost } from "./cost";

const NOW = new Date("2026-06-10T12:00:00Z");
const nowEpoch = Math.floor(NOW.getTime() / 1000);
const DAY = 86_400;

function storeWith(first: number, second: number): CostStore {
  const mk = (costUsd: number, ageDays: number) => ({
    inputTokens: 100,
    outputTokens: 50,
    model: "sonnet",
    stage: "build",
    issue: "1",
    costUsd,
    costSource: "reported",
    ts: "2026-06-05T00:00:00Z",
    tsEpoch: nowEpoch - ageDays * DAY,
  });
  const entries = [mk(first, 7.5), mk(second, 2.5)].filter((e) => e.costUsd > 0);
  return {
    readCostEntries: async () => entries,
    readContextEfficiencyEvents: async () => [],
    readRunHistory: async () => [],
    now: () => NOW,
  } as unknown as CostStore;
}

const trendLine = (t: string) => t.split("\n").find((l) => /trend/i.test(l)) ?? "";

test.each([
  ["AC-1/AC-3: up", 4, 5, "increasing", 25, "↑ 25% (increasing)"],
  ["AC-1/AC-3: down", 4, 3, "decreasing", -25, "↓ 25% (decreasing)"],
  ["AC-1/AC-3: stable at exactly 10%", 10, 11, "stable", 10, "→ stable"],
  ["AC-2/AC-3: zero first half", 0, 3, "increasing", null, ""],
])("%s", async (_n, first, second, direction, pct, line) => {
  const store = storeWith(first, second);
  const json = JSON.parse((await runCost(["show", "--period", "10", "--json"], store)).stdout);
  expect(json.trend.direction).toBe(direction);
  expect(json.trend.pct).toBe(pct);
  const text = trendLine((await runCost(["show", "--period", "10"], store)).stdout);
  expect(text).not.toBe("");
  if (pct === null) expect(text).not.toContain("%");
  else expect(text).toContain(line);
});
