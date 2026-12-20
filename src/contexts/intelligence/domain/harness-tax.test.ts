import { describe, expect, test } from "bun:test";
import { auditHarnessTax, type HarnessTurnSample, recommendHarnessPrunes } from "./harness-tax";

describe("HarnessTax Profiler & Auto-Pruner (UC Berkeley, Dec 2026)", () => {
  test("quantifies 2x+ harness tax from cache misses, duplicate reads, tool bloat, and dead retries", () => {
    const bloatedRun: HarnessTurnSample[] = [
      {
        turn: 1,
        stage: "build",
        tool: "read",
        targetPath: "src/main.ts",
        promptTokens: 20_000,
        cachedPromptTokens: 2_000,
        completionTokens: 400,
        toolOutputTokens: 1_200,
        costUsd: 0.4,
      },
      {
        turn: 2,
        stage: "build",
        tool: "read",
        targetPath: "src/main.ts",
        promptTokens: 25_000,
        cachedPromptTokens: 3_000,
        completionTokens: 500,
        toolOutputTokens: 12_000,
        costUsd: 0.55,
      },
      {
        turn: 3,
        stage: "build",
        tool: "bash",
        promptTokens: 30_000,
        cachedPromptTokens: 4_000,
        completionTokens: 600,
        toolOutputTokens: 15_000,
        costUsd: 0.65,
        deadRetry: true,
      },
    ];
    const report = auditHarnessTax("run-bloated", bloatedRun);
    expect(report.grade).toBe("HIGH_TAX");
    expect(report.effectiveCostMultiplier).toBeGreaterThan(2.0);
    expect(report.redundantReadCount).toBe(1);
    expect(report.deadRetryTurns).toBe(1);
    expect(report.toolBloatTurns).toBe(2);

    const plan = recommendHarnessPrunes(report);
    expect(plan.actions.length).toBe(4);
    expect(plan.projectedMultiplierAfterPrune).toBeLessThan(report.effectiveCostMultiplier);
  });

  test("grades lean prompt-cached runs with zero retries as LEAN", () => {
    const leanRun: HarnessTurnSample[] = [
      {
        turn: 1,
        stage: "build",
        tool: "read",
        targetPath: "src/a.ts",
        promptTokens: 20_000,
        cachedPromptTokens: 18_000,
        completionTokens: 300,
        toolOutputTokens: 800,
        costUsd: 0.08,
      },
      {
        turn: 2,
        stage: "build",
        tool: "edit",
        targetPath: "src/a.ts",
        promptTokens: 21_000,
        cachedPromptTokens: 19_000,
        completionTokens: 350,
        toolOutputTokens: 400,
        costUsd: 0.09,
      },
    ];
    const report = auditHarnessTax("run-lean", leanRun);
    expect(report.grade).toBe("LEAN");
    expect(report.effectiveCostMultiplier).toBeLessThanOrEqual(1.1);
    expect(recommendHarnessPrunes(report).actions).toEqual([]);
  });
});
