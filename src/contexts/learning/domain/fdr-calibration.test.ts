import { describe, expect, test } from "bun:test";
import {
  applyBenjaminiHochbergFdr,
  correlatedGraderFpRate,
  evaluateMultiVariantFdr,
  slashSpecGamingGenome,
} from "./fdr-calibration";
import type { ScaffoldGenome } from "./mgm-evolve";

describe("BH-FDR Calibration, Correlated Graders & Slashing (SelectionBias.lean)", () => {
  test("applyBenjaminiHochbergFdr rejects noisy winner's-curse p=0.04 when testing 5 variants", () => {
    // Unadjusted alpha=0.05 would falsely promote v1 (p=0.04), but BH rank-1 threshold is 0.01
    const report = applyBenjaminiHochbergFdr(
      [
        { id: "v1", pValue: 0.04 },
        { id: "v2", pValue: 0.12 },
        { id: "v3", pValue: 0.35 },
        { id: "v4", pValue: 0.62 },
        { id: "v5", pValue: 0.88 },
      ],
      0.05,
    );
    expect(report.approvedIds).toEqual([]);
    expect(report.rejectedIds).toHaveLength(5);
    expect(report.expectedNullFalsePositives).toBe(0.25);
  });

  test("applyBenjaminiHochbergFdr step-up approves genuine signal ranks 1..k", () => {
    const report = applyBenjaminiHochbergFdr(
      [
        { id: "real-a", pValue: 0.004 },
        { id: "real-b", pValue: 0.018 },
        { id: "noise-c", pValue: 0.041 },
        { id: "noise-d", pValue: 0.5 },
      ],
      0.05,
    );
    // rank 1: 0.004 <= 0.0125; rank 2: 0.018 <= 0.025; rank 3: 0.041 > 0.0375
    expect(report.approvedIds).toEqual(["real-a", "real-b"]);
    expect(report.rejectedIds).toEqual(["noise-c", "noise-d"]);
  });

  test("correlatedGraderFpRate degrades smoothly from independent alpha1*alpha2 to min(alpha1,alpha2)", () => {
    expect(correlatedGraderFpRate(0.1, 0.2, 0)).toBe(0.02);
    expect(correlatedGraderFpRate(0.1, 0.2, 1)).toBe(0.1);
    expect(correlatedGraderFpRate(0.1, 0.2, 0.5)).toBe(0.06);
  });

  test("slashSpecGamingGenome penalizes fitness/taskScores and records directive immutably", () => {
    const genome: ScaffoldGenome = {
      id: "alpha-g2",
      lineageId: "alpha",
      generation: 2,
      parentIds: ["alpha-g1"],
      backboneModel: "sonnet",
      promptDirectives: ["keep tests clean"],
      routingWeights: { bugfix: 0.8 },
      verificationFlags: ["enforce-spec-synth"],
      taskScores: { bugfix: 82, security: 20 },
      fitness: 51,
    };
    const slashed = slashSpecGamingGenome(genome, 35, "vacuous_spec");
    expect(slashed.fitness).toBe(16);
    expect(slashed.taskScores).toEqual({ bugfix: 47, security: 0 });
    expect(slashed.promptDirectives).toContain("[slashed:vacuous_spec]");
    // Original genome must remain untouched
    expect(genome.fitness).toBe(51);
  });

  test("evaluateMultiVariantFdr evaluates paired runs across multiple candidate variants", () => {
    const samples = [
      ...Array.from({ length: 8 }, (_, i) => ({
        runId: `r${i}`,
        variant: "baseline",
        passed: false,
      })),
      ...Array.from({ length: 8 }, (_, i) => ({
        runId: `r${i}`,
        variant: "strong",
        passed: true,
      })),
      ...Array.from({ length: 8 }, (_, i) => ({
        runId: `r${i}`,
        variant: "noisy",
        passed: i < 4,
      })),
    ];
    const fdr = evaluateMultiVariantFdr(samples, "baseline", 0.05);
    expect(fdr.totalTested).toBe(2);
    expect(fdr.approvedIds).toEqual(["strong"]);
    expect(fdr.rejectedIds).toEqual(["noisy"]);
  });
});
