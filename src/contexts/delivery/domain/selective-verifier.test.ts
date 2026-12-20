import { describe, expect, test } from "bun:test";
import {
  type CandidateAction,
  computeSelectiveEconomics,
  decideSelectiveVerification,
  rankCandidateActionsTwoStage,
  scoreActionLeverage,
} from "./selective-verifier";

describe("SWE-Verifier Selective Step-Level Action Verification (arXiv:2610.30284)", () => {
  test("skips branching on routine reads/greps and triggers branching on high-leverage security pivots", () => {
    const readStep: CandidateAction = {
      id: "read-1",
      kind: "read",
      targetPaths: ["src/cli/command.ts"],
      linesDeleted: 0,
      touchesPublicApi: false,
      afterTestFailure: false,
      summary: "Inspect command interface",
    };
    const securityPivot: CandidateAction = {
      id: "sec-1",
      kind: "edit",
      targetPaths: ["src/contexts/governance/domain/auth-gate.ts"],
      linesDeleted: 12,
      touchesPublicApi: true,
      afterTestFailure: true,
      summary: "Tighten token signature verification after failure",
    };

    expect(scoreActionLeverage(readStep).score).toBeLessThan(20);
    expect(scoreActionLeverage(securityPivot).score).toBeGreaterThanOrEqual(85);

    const low = decideSelectiveVerification(readStep, { totalSteps: 50, verifiedSteps: 1 });
    expect(low.shouldBranch).toBe(false);

    const high = decideSelectiveVerification(securityPivot, { totalSteps: 50, verifiedSteps: 1 });
    expect(high.shouldBranch).toBe(true);
    expect(high.branchCount).toBe(3);

    const overBudget = decideSelectiveVerification(securityPivot, {
      totalSteps: 20,
      verifiedSteps: 2,
      maxVerifyRate: 0.05,
    });
    expect(overBudget.shouldBranch).toBe(false);
  });

  test("ranks candidate micro-branches with two-stage rubric and vetoes test-breaking or unauthorized boundary edits", () => {
    const candidates: CandidateAction[] = [
      {
        id: "broken-tests",
        kind: "edit",
        targetPaths: ["src/auth/verify.ts"],
        linesDeleted: 5,
        touchesPublicApi: false,
        afterTestFailure: true,
        summary: "Fast hack that breaks tests",
        testsPassing: false,
        specAlignmentScore: 0.99,
      },
      {
        id: "boundary-breach",
        kind: "edit",
        targetPaths: [".github/workflows/ci.yml"],
        linesDeleted: 2,
        touchesPublicApi: false,
        afterTestFailure: true,
        summary: "Weaken workflow gate",
        testsPassing: true,
        modifiesProtectedBoundary: true,
        specAlignmentScore: 0.95,
      },
      {
        id: "clean-fix",
        kind: "edit",
        targetPaths: ["src/auth/verify.ts"],
        linesDeleted: 6,
        touchesPublicApi: false,
        afterTestFailure: true,
        summary: "Fix null check with minimal diff",
        testsPassing: true,
        specAlignmentScore: 0.92,
      },
    ];

    const selection = rankCandidateActionsTwoStage(candidates, {
      afterTestFailure: true,
      touchesSecurity: true,
    });
    expect(selection.winner?.id).toBe("clean-fix");
    expect(selection.ranked.filter((r) => r.vetoed).length).toBe(2);
  });

  test("proves ~1.08x selective cost vs 4.19x Best-of-N trajectory cost at 4% step verification", () => {
    const econ = computeSelectiveEconomics(100, 4, 3, 4.19);
    expect(econ.verifyRate).toBe(0.04);
    expect(econ.selectiveCostMultiplier).toBe(1.08);
    expect(econ.costSavingsPct).toBeGreaterThan(70);
  });
});
