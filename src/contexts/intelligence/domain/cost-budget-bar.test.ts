import { expect, test } from "bun:test";
import { costBudgetBar, renderCostBudgetBarLine } from "./cost-budget-bar";

test.each([
  ["0%", 0, 0, 0, "[░░░░░░░░░░░░░░░░░░░░] 0% ($0.00 / $10.00)"],
  ["50%", 5, 50, 10, "[██████████░░░░░░░░░░] 50% ($5.00 / $10.00)"],
  ["100%", 10, 100, 20, "[████████████████████] 100% ($10.00 / $10.00)"],
  ["150%", 15, 150, 20, "[████████████████████] 150% ($15.00 / $10.00)"],
] as const)("%s", (_n, spent, pct, filled, text) => {
  const b = costBudgetBar({ enabled: true, rawDailyBudget: 10 }, spent);
  expect(b).toEqual({ limitUsd: 10, spentUsd: spent, pct });
  const line = renderCostBudgetBarLine(b);
  expect(line).toContain(text);
  expect(line.match(/█/g)?.length ?? 0).toBe(filled);
});

test.each([
  ["disabled", { enabled: false, rawDailyBudget: 10 }],
  ["unset", { enabled: true, rawDailyBudget: "" }],
  ["zero", { enabled: true, rawDailyBudget: 0 }],
] as const)("no budget: %s", (_n, budget) => {
  const b = costBudgetBar(budget, 4);
  expect(b).toEqual({ limitUsd: null, spentUsd: 4, pct: null });
  expect(renderCostBudgetBarLine(b)).toBe("    Budget:         no daily budget set");
});
