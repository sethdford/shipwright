import { describe, expect, test } from "bun:test";
import { computeParetoFrontier, evolveHarness } from "./harness-evolve";
import { parseEvolveHarnessArgs, renderHarnessEvolveReport } from "./harness-evolve-render";
import { exactPairedSignTest } from "./sign-test";

describe("computeParetoFrontier", () => {
  test("marks strictly dominated variants as non-optimal", () => {
    const out = computeParetoFrontier([
      {
        variant: "v1",
        runs: 10,
        passedRuns: 7,
        passRatePct: 70,
        avgMutationKillPct: 75,
        costPerMergedPrUsd: 2.0,
      },
      {
        variant: "v2",
        runs: 10,
        passedRuns: 9,
        passRatePct: 90,
        avgMutationKillPct: 88,
        costPerMergedPrUsd: 1.5,
      },
      {
        variant: "v3-cheap",
        runs: 10,
        passedRuns: 8,
        passRatePct: 80,
        avgMutationKillPct: 80,
        costPerMergedPrUsd: 0.6,
      },
    ]);
    const byName = Object.fromEntries(out.map((v) => [v.variant, v.paretoOptimal]));
    expect(byName.v1).toBe(false);
    expect(byName.v2).toBe(true);
    expect(byName["v3-cheap"]).toBe(true);
  });
});

describe("exactPairedSignTest", () => {
  test("promotes when 6/6 wins with 0 regressions (p = 0.0156 <= 0.05)", () => {
    const v = exactPairedSignTest(6, 0, 1, "v2", "v1", 0.05);
    expect(v.promoted).toBe(true);
    expect(v.pValue).toBeLessThanOrEqual(0.05);
  });

  test("rejects immediately when any regression occurs", () => {
    const v = exactPairedSignTest(8, 1, 0, "v2", "v1", 0.05);
    expect(v.promoted).toBe(false);
    expect(v.reason).toContain("regression");
  });

  test("holds when sample size is too small", () => {
    const v = exactPairedSignTest(3, 0, 0, "v2", "v1", 0.05);
    expect(v.promoted).toBe(false);
    expect(v.pValue).toBeCloseTo(0.125, 3);
  });
});

describe("evolveHarness", () => {
  test("runs full Pareto + paired sign-test + reflective proposals + failure graph", () => {
    const samples = Array.from({ length: 6 }, (_, i) => [
      {
        runId: `r${i}`,
        variant: "baseline",
        passed: i < 3,
        mutationKillPct: 72,
        costUsd: 3.0,
        failureClass: i >= 3 ? "timeout" : undefined,
        file: "src/pipeline/runner.ts",
        reworkCycles: 2,
      },
      {
        runId: `r${i}`,
        variant: "gepa-v2",
        passed: true,
        mutationKillPct: 91,
        costUsd: 1.2,
      },
    ]).flat();

    const report = evolveHarness(samples, {
      baselineVariant: "baseline",
      candidateVariant: "gepa-v2",
    });
    expect(report.paretoFrontier).toEqual(["gepa-v2"]);
    expect(report.promotion?.promoted).toBe(true);
    expect(report.proposals.map((p) => p.category)).toContain("prompt_tightening");
    expect(report.proposals.map((p) => p.category)).toContain("context_budget");
    expect(report.proposals.map((p) => p.category)).toContain("model_routing");
    expect(report.proposals.map((p) => p.category)).toContain("skill_compilation");
    expect(renderHarnessEvolveReport(report)).toContain("[PARETO] gepa-v2");
  });

  test("parses CLI flags cleanly", () => {
    const args = parseEvolveHarnessArgs([
      "--events",
      "runs.jsonl",
      "--baseline",
      "v1",
      "--candidate",
      "v2",
      "--alpha",
      "0.01",
      "--require-promotion",
      "--json",
    ]);
    expect(args).toEqual({
      help: false,
      json: true,
      mode: "gepa",
      eventsPath: "runs.jsonl",
      baselineVariant: "v1",
      candidateVariant: "v2",
      alpha: 0.01,
      requirePromotion: true,
    });
  });
});
