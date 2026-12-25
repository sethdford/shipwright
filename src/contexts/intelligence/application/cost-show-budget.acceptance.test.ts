import { describe, expect, test } from "bun:test";
import type { CostRecord } from "../domain/cost";
import type { CostStore } from "../ports";
import { runCost } from "./cost";

const NOW = new Date("2026-12-25T12:00:00Z");
const DAY = Math.floor(Date.UTC(2026, 11, 25) / 1000);

function rec(costUsd: number, tsEpoch: number): CostRecord {
  return {
    inputTokens: 1,
    outputTokens: 1,
    model: "sonnet",
    stage: "build",
    issue: "1",
    costUsd,
    costSource: "reported",
    ts: new Date(tsEpoch * 1000).toISOString(),
    tsEpoch,
  };
}

function store(budget: { enabled: boolean; raw: unknown }, today: number): CostStore {
  const entries = [rec(3, DAY - 3600), rec(today, DAY + 60)];
  return {
    readCostEntries: async () => entries,
    readBudget: async () => ({ enabled: budget.enabled, rawDailyBudget: budget.raw }),
    readContextEfficiencyEvents: async () => [],
    readRunHistory: async () => [],
    now: () => NOW,
  } as unknown as CostStore;
}

const CASES = [
  { name: "50%", b: { enabled: true, raw: 10 }, spent: 5, limit: 10, pct: 50, pctText: "50%" },
  { name: "100%", b: { enabled: true, raw: 10 }, spent: 10, limit: 10, pct: 100, pctText: "100%" },
  { name: "150%", b: { enabled: true, raw: 10 }, spent: 15, limit: 10, pct: 150, pctText: "150%" },
  { name: "none", b: { enabled: false, raw: "" }, spent: 4, limit: null, pct: null, pctText: "" },
];

describe("cost show daily budget bar", () => {
  for (const c of CASES) {
    test(`AC-1..4: ${c.name}`, async () => {
      const s = store(c.b, c.spent);
      const json = JSON.parse((await runCost(["show", "--json"], s)).stdout);
      const bs = (await runCost(["budget", "show"], s)).stdout;
      const budgetShowSpent = bs.match(/Today:\s+\$(\d+\.\d\d)/)?.[1];

      // AC-1 / AC-4: json carries budget, spending and pct; spending matches budget show
      expect(json.daily_budget.limit_usd).toBe(c.limit);
      expect(json.daily_budget.spent_usd).toBe(c.spent);
      expect(json.daily_budget.pct).toBe(c.pct);
      if (budgetShowSpent) expect(json.daily_budget.spent_usd.toFixed(2)).toBe(budgetShowSpent);

      const text = (await runCost(["show"], s)).stdout;
      const line = text.split("\n").find((l) => /budget/i.test(l));
      expect(line).toBeDefined();
      if (c.limit === null) {
        // AC-3: single "no daily budget set" line
        expect(text.match(/no daily budget set/g)?.length).toBe(1);
        return;
      }
      // AC-2: real percentage, amounts, full bar when over/at 100%
      expect(line).toContain(c.pctText);
      expect(line).toContain(`$${c.spent.toFixed(2)}`);
      expect(line).toContain(`$${c.limit.toFixed(2)}`);
      const full = /(.)\1{19}/u.test(line as string);
      expect(full).toBe(c.pct >= 100);
    });
  }
});
