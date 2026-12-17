import { describe, expect, test } from "bun:test";
import {
  calculateTokenCost,
  DEFAULT_MODEL_PRICING,
  evaluateDailyBudget,
  parseCostArgs,
  resolveModelTier,
} from "./cost";
import { summarizeContextEfficiency, summarizeCosts, summarizeOutcomes } from "./cost-render";

describe("cost domain", () => {
  test("resolves model tiers and calculates token costs accurately", () => {
    expect(resolveModelTier("claude-opus-5-5")).toBe("opus");
    expect(resolveModelTier("claude-sonnet-4-6")).toBe("sonnet");
    expect(resolveModelTier("claude-haiku-4-5")).toBe("haiku");
    expect(resolveModelTier("unknown-model")).toBe("sonnet");
    // 50k input ($5/M = 0.25) + 10k output ($25/M = 0.25) = 0.50
    expect(calculateTokenCost(50_000, 10_000, "opus", DEFAULT_MODEL_PRICING)).toBe(0.5);
  });

  test("evaluates daily budget fail-closed with shared cap semantics", () => {
    expect(evaluateDailyBudget({ enabled: true, rawDailyBudget: 0.0 }, 10, 1).code).toBe(0);
    expect(evaluateDailyBudget({ enabled: true, rawDailyBudget: "0.00" }, 10, 1).code).toBe(0);
    expect(evaluateDailyBudget({ enabled: true, rawDailyBudget: null }, 0, 1).code).toBe(2);
    expect(evaluateDailyBudget({ enabled: true, rawDailyBudget: 0.5 }, 0, 1).code).toBe(2);
    // Spent 4, est 1, cap 5 => lands on cap (80% warning -> exit 1)
    expect(evaluateDailyBudget({ enabled: true, rawDailyBudget: 5 }, 4, 1).code).toBe(1);
    // Spent already at cap 4 => blocked (exit 2)
    expect(evaluateDailyBudget({ enabled: true, rawDailyBudget: 4 }, 4, 1).code).toBe(2);
  });

  test("parses subcommands and summarizes costs, context efficiency, and outcomes", () => {
    expect(parseCostArgs(["show", "--period", "30", "--json", "--by-stage"])).toEqual({
      ok: true,
      value: { kind: "show", periodDays: 30, json: true, byStage: true, byIssue: false },
    });
    expect(parseCostArgs(["budget", "set", "50.00"])).toEqual({
      ok: true,
      value: { kind: "budget-set", amountUsd: 50 },
    });
    expect(parseCostArgs(["bogus"]).ok).toBe(false);

    const summary = summarizeCosts(
      [
        {
          inputTokens: 1000,
          outputTokens: 500,
          model: "sonnet",
          stage: "build",
          issue: "42",
          costUsd: 1.25,
          costSource: "estimated",
          ts: "2026-12-17T00:00:00Z",
          tsEpoch: 1_797_465_600,
        },
      ],
      7,
      1_797_465_700,
    );
    expect(summary.totalCostUsd).toBe(1.25);
    expect(summary.byStage.build).toBe(1.25);
    expect(summary.byIssue["42"]).toBe(1.25);

    const eff = summarizeContextEfficiency([
      {
        rawPromptChars: 200_000,
        trimmedPromptChars: 180_000,
        trimRatio: 10,
        budgetUtilization: 100,
      },
      {
        rawPromptChars: 150_000,
        trimmedPromptChars: 150_000,
        trimRatio: 0,
        budgetUtilization: 83.3,
      },
    ]);
    expect(eff.charsDiscarded).toBe(20_000);
    expect(eff.avgBudgetUsedPct).toBe(91.7);

    const out = summarizeOutcomes([
      {
        pipelineId: "p1",
        costUsd: 2,
        success: true,
        model: "sonnet",
        template: "std",
        ts: "",
        tsEpoch: 1,
      },
      {
        pipelineId: "p2",
        costUsd: 1,
        success: false,
        model: "sonnet",
        template: "std",
        ts: "",
        tsEpoch: 2,
      },
    ]);
    expect(out.costPerSuccessUsd).toBe(3);
  });
});
