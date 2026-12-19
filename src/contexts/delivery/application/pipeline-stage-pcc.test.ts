import { describe, expect, test } from "bun:test";
import type { ProofReceipt } from "../domain/proof-receipt";
import { evaluatePipelinePcc } from "./pipeline-stage-pcc";

function makeReceipt(overrides: Partial<ProofReceipt> = {}): ProofReceipt {
  return {
    schema: 1,
    runId: "run-1",
    issueNumber: "42",
    branch: "feat/test",
    baseBranch: "main",
    commitSha: "abcdef1234567890abcdef1234567890abcdef12",
    generatedAt: "2026-12-19T12:00:00Z",
    sizing: { tier: "small", topology: "solo", roles: ["builder"], attempts: 1 },
    verification: {
      testCommand: "bun test",
      testsPassed: true,
      diffAuditPassed: true,
      diffBlocking: [],
      reviewApproved: false,
      appProofStatus: "pass",
    },
    formalProof: { solver: "z3", proved: 6, counterexamples: 0, verdict: "proved" },
    digests: {
      patchSha256: "a".repeat(64),
      testOutputSha256: "b".repeat(64),
      receiptSha256: "c".repeat(64),
    },
    dora: { selfHealCycles: 0, costUsd: 0.5 },
    ...overrides,
  };
}

describe("evaluatePipelinePcc (v7.0 live pipeline PCC auto-assembly)", () => {
  test("authorizes ALLOW_ZERO_HUMAN_MERGE for pure implementation diff with full proofs", () => {
    const diff = "+++ b/src/contexts/planning/domain/rate-limiter.ts\n+export const LIMIT = 100;\n";
    const { report } = evaluatePipelinePcc({
      commitSha: "abcdef1234567890abcdef1234567890abcdef12",
      diff,
      receipt: makeReceipt(),
    });
    expect(report.verdict).toBe("ALLOW_ZERO_HUMAN_MERGE");
    expect(report.passedCount).toBe(8);
  });

  test("requires human exception when pipeline diff touches verification kernel without review approval", () => {
    const diff = "+++ b/src/contexts/quality/domain/pcc-kernel.ts\n+// kernel edit\n";
    const { report } = evaluatePipelinePcc({
      commitSha: "abcdef1234567890abcdef1234567890abcdef12",
      diff,
      receipt: makeReceipt(),
    });
    expect(report.verdict).toBe("REQUIRE_HUMAN_EXCEPTION");
    expect(report.failedGates).toEqual(["G7_REVIEW_EXCEPTION"]);
  });
});
