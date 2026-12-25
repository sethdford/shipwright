import { describe, expect, test } from "bun:test";
import type { CostRecord } from "./cost";
import { costEntryStats, renderCostEntryStatsLines } from "./cost-entry-stats";

const entries = (costs: number[]) => costs.map((costUsd) => ({ costUsd }) as CostRecord);

describe("costEntryStats", () => {
  test.each([
    [[], 0, 0, "$0.00", "$0.00"],
    [[1, 2.5, 6], 3.1667, 6, "$3.17", "$6.00"],
    [[0.1, 0.4], 0.25, 0.4, "$0.25", "$0.40"],
  ])("%p -> avg %p, max %p", (costs, avg, max, avgText, maxText) => {
    const total = costs.reduce((s, c) => s + c, 0);
    const stats = costEntryStats(entries(costs), total);
    expect(stats).toEqual({ avgCostUsd: avg, maxCostUsd: max });
    const [avgLine, maxLine] = renderCostEntryStatsLines(stats);
    expect(avgLine).toContain(`Avg per entry:  ${avgText}`);
    expect(maxLine).toContain(`Highest entry:  ${maxText}`);
  });
});
