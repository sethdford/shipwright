import { describe, expect, test } from "bun:test";
import { computeBatsAllocation, renderBatsBudgetBlock } from "./bats-budget";

describe("BATS Budget-Aware Test-Time Scaling domain", () => {
  test("computes ample allocation when iterations and USD are plentiful", () => {
    const snap = {
      iteration: 0,
      maxIterations: 10,
      spentUsd: 1.0,
      budgetLimitUsd: 25.0,
      elapsedMs: 60_000,
      maxWallClockMs: 3_600_000,
    };
    const alloc = computeBatsAllocation(snap);
    expect(alloc.urgency).toBe("ample");
    expect(alloc.maxTurns).toBe(30);
    expect(alloc.effort).toBe("high");
    expect(alloc.maxBudgetUsd).toBe(5);
    const block = renderBatsBudgetBlock(snap, alloc);
    expect(block).toContain("iterations_left=10/10");
    expect(block).toContain("budget_left=$24.00");
    expect(block).toContain("wall_clock_left=59m");
  });

  test("tightens turns, budget cap, and effort when budget is critical", () => {
    const snap = {
      iteration: 9,
      maxIterations: 10,
      spentUsd: 22.5,
      budgetLimitUsd: 25.0,
      elapsedMs: 3_300_000,
      maxWallClockMs: 3_600_000,
    };
    const alloc = computeBatsAllocation(snap);
    expect(alloc.urgency).toBe("critical");
    expect(alloc.maxTurns).toBeLessThan(30);
    expect(alloc.maxBudgetUsd).toBe(2.5);
    expect(alloc.effort).toBe("medium");
    expect(renderBatsBudgetBlock(snap, alloc)).toContain("Budget is critical");
  });
});
