import { describe, expect, test } from "bun:test";
import {
  type CrossBackboneEval,
  crossLineageHybridize,
  reactionNormMutate,
  renderMgmEvolutionReport,
  runMgmEvolutionCycle,
  type ScaffoldGenome,
  selectArchiveParents,
  type TrajectoryFailure,
  verifyCrossBackboneTransfer,
} from "./mgm-evolve";

const SEED_A: ScaffoldGenome = {
  id: "linA-g1",
  lineageId: "linA",
  generation: 1,
  parentIds: [],
  backboneModel: "claude-sonnet-4-6",
  promptDirectives: ["prefer-small-diffs"],
  routingWeights: { backend: 0.85, frontend: 0.45 },
  verificationFlags: ["enforce-typecheck"],
  taskScores: { backend: 91, frontend: 62 },
  fitness: 76.5,
};

const SEED_B: ScaffoldGenome = {
  id: "linB-g1",
  lineageId: "linB",
  generation: 1,
  parentIds: [],
  backboneModel: "gemini-2.5-pro",
  promptDirectives: ["capture-dom-invariants"],
  routingWeights: { backend: 0.5, frontend: 0.9 },
  verificationFlags: ["enforce-browser-proof"],
  taskScores: { backend: 68, frontend: 94 },
  fitness: 81,
};

describe("MGM Cross-Lineage Scaffold Evolution", () => {
  test("selectArchiveParents preserves niche winners across distinct lineages", () => {
    const parents = selectArchiveParents([SEED_A, SEED_B], 2);
    expect(parents.map((p) => p.id)).toEqual(["linA-g1", "linB-g1"]);
  });

  test("reactionNormMutate synthesizes multi-trajectory invariants and verification flags", () => {
    const failures: TrajectoryFailure[] = [
      {
        taskId: "t1",
        category: "backend",
        failureClass: "spec_drift",
        rootCause: "missing null check",
        costUsd: 0.4,
        backboneModel: "claude-sonnet-4-6",
      },
      {
        taskId: "t2",
        category: "security",
        failureClass: "policy_bypass",
        rootCause: "unscoped write",
        costUsd: 0.5,
        backboneModel: "gemini-2.5-pro",
      },
    ];
    const child = reactionNormMutate(SEED_A, failures);
    expect(child.generation).toBe(2);
    expect(child.parentIds).toEqual(["linA-g1"]);
    expect(child.verificationFlags).toContain("enforce-spec-synth");
    expect(child.verificationFlags).toContain("enforce-refineact");
    expect(child.promptDirectives.some((d) => d.includes("[invariant:spec_drift]"))).toBe(true);
    expect(child.fitness).toBeGreaterThan(SEED_A.fitness);
  });

  test("crossLineageHybridize combines winning category strengths from two lineages", () => {
    const hybrid = crossLineageHybridize(SEED_A, SEED_B);
    expect(hybrid.lineageId).toBe("linAxlinB");
    expect(hybrid.taskScores.backend).toBe(91);
    expect(hybrid.taskScores.frontend).toBe(94);
    expect(hybrid.fitness).toBe(92.5);
    expect(hybrid.verificationFlags).toContain("enforce-typecheck");
    expect(hybrid.verificationFlags).toContain("enforce-browser-proof");
  });

  test("verifyCrossBackboneTransfer gates promotion on multi-family transfer", () => {
    const weak: CrossBackboneEval[] = [
      { genomeId: "hyb", backboneFamily: "claude", passRatePct: 92, sampleCount: 10 },
      { genomeId: "hyb", backboneFamily: "gemini", passRatePct: 55, sampleCount: 10 },
    ];
    expect(verifyCrossBackboneTransfer(weak).transferred).toBe(false);

    const strong: CrossBackboneEval[] = [
      { genomeId: "hyb", backboneFamily: "claude", passRatePct: 90, sampleCount: 10 },
      { genomeId: "hyb", backboneFamily: "gemini", passRatePct: 86, sampleCount: 10 },
    ];
    const verdict = verifyCrossBackboneTransfer(strong);
    expect(verdict.transferred).toBe(true);
    expect(verdict.avgPassPct).toBe(88);
  });

  test("runMgmEvolutionCycle produces offspring, checks transfer, and renders report", () => {
    const report = runMgmEvolutionCycle(
      [SEED_A, SEED_B],
      [
        {
          taskId: "t9",
          category: "backend",
          failureClass: "flaky_timeout",
          rootCause: "race",
          costUsd: 0.3,
          backboneModel: "claude",
        },
      ],
      [
        { genomeId: "candidate", backboneFamily: "claude", passRatePct: 92, sampleCount: 8 },
        { genomeId: "candidate", backboneFamily: "openai", passRatePct: 84, sampleCount: 8 },
      ],
      "mgm",
    );
    expect(report.offspring.length).toBe(2);
    expect(report.promotedGenomeId).toBe("hyb-linAxlinB-g2");
    expect(renderMgmEvolutionReport(report)).toContain("Promoted genome: hyb-linAxlinB-g2");
  });
});
