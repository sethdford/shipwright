import { describe, expect, test } from "bun:test";
import type { ProofReceipt } from "../domain/proof-receipt";
import { loadCegarRepairDirective } from "./pipeline-cegar-directive";
import {
  evaluatePipelinePcc,
  type PipelinePccArtifacts,
  parsePipelinePccArtifacts,
} from "./pipeline-stage-pcc";

const RECEIPT_SHA = "c".repeat(64);
const COMMIT_SHA = "abcdef1234567890abcdef1234567890abcdef12";

function makeReceipt(overrides: Partial<ProofReceipt> = {}): ProofReceipt {
  return {
    schema: 1,
    runId: "run-1",
    issueNumber: "42",
    branch: "feat/test",
    baseBranch: "main",
    commitSha: COMMIT_SHA,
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
      receiptSha256: RECEIPT_SHA,
    },
    dora: { selfHealCycles: 0, costUsd: 0.5 },
    ...overrides,
  };
}

function makeVerifiedArtifacts(
  overrides: Partial<PipelinePccArtifacts> = {},
): PipelinePccArtifacts {
  return {
    specReport: {
      digest: "eccd4ac4",
      satisfiable: true,
      specLockPassed: true,
      requirementCount: 3,
    },
    satisfixReport: { coveragePct: 100, unboundCount: 0, failedCount: 0, satisficingSignals: 0 },
    patchGuardAudit: { exploitsFound: 0, shallowBypassesFound: 0, cvesChecked: 10 },
    shadowReport: { totalReplayed: 25, equivalencePct: 100, unexpectedDrifts: 0 },
    mutationReport: { killed: 18, total: 20, killPct: 90 },
    attestationSignature: { receiptSha256: RECEIPT_SHA, verified: true, slsaLevel: 3 },
    ...overrides,
  };
}

describe("evaluatePipelinePcc (fail-closed real proof assembly)", () => {
  test("fails closed when proof artifacts are missing instead of fabricating 100% pass", () => {
    const diff = "+++ b/src/contexts/planning/domain/rate-limiter.ts\n+export const LIMIT = 100;\n";
    const { report } = evaluatePipelinePcc({ commitSha: COMMIT_SHA, diff, receipt: makeReceipt() });
    expect(report.verdict).toBe("REJECT_PROOF_FAILED");
    expect(report.failedGates).toEqual([
      "G1_FORMAL_SPEC",
      "G3_SATISFIX_100",
      "G4_PATCHGUARD_CVE",
      "G5_SHADOW_TWIN",
      "G6_MUTATION_KILL",
      "G8_SIGNED_RECEIPT",
    ]);
  });

  test("authorizes ALLOW_ZERO_HUMAN_MERGE when all real proof artifacts & bound signature pass", () => {
    const diff = "+++ b/src/contexts/planning/domain/rate-limiter.ts\n+export const LIMIT = 100;\n";
    const { report } = evaluatePipelinePcc({
      commitSha: COMMIT_SHA,
      diff,
      receipt: makeReceipt(),
      artifacts: makeVerifiedArtifacts(),
    });
    expect(report.verdict).toBe("ALLOW_ZERO_HUMAN_MERGE");
    expect(report.passedCount).toBe(8);
  });

  test("rejects G3_SATISFIX_100 when live diff contains satisficing shortcuts even with clean report", () => {
    const diff =
      "+++ b/src/contexts/planning/domain/rate-limiter.test.ts\n+test.skip('bypass', () => {});\n";
    const { report } = evaluatePipelinePcc({
      commitSha: COMMIT_SHA,
      diff,
      receipt: makeReceipt(),
      artifacts: makeVerifiedArtifacts(),
    });
    expect(report.verdict).toBe("REJECT_PROOF_FAILED");
    expect(report.failedGates).toContain("G3_SATISFIX_100");
  });

  test("rejects G8_SIGNED_RECEIPT when attestation digest does not match receiptSha256", () => {
    const diff = "+++ b/src/contexts/planning/domain/rate-limiter.ts\n+export const LIMIT = 100;\n";
    const { report } = evaluatePipelinePcc({
      commitSha: COMMIT_SHA,
      diff,
      receipt: makeReceipt(),
      artifacts: makeVerifiedArtifacts({
        attestationSignature: { receiptSha256: "f".repeat(64), verified: true, slsaLevel: 3 },
      }),
    });
    expect(report.verdict).toBe("REJECT_PROOF_FAILED");
    expect(report.failedGates).toEqual(["G8_SIGNED_RECEIPT"]);
  });

  test("requires human exception when pipeline diff touches verification kernel without review approval", () => {
    const diff = "+++ b/src/contexts/quality/domain/pcc-kernel.ts\n+// kernel edit\n";
    const { report } = evaluatePipelinePcc({
      commitSha: COMMIT_SHA,
      diff,
      receipt: makeReceipt(),
      artifacts: makeVerifiedArtifacts(),
    });
    expect(report.verdict).toBe("REQUIRE_HUMAN_EXCEPTION");
    expect(report.failedGates).toEqual(["G7_REVIEW_EXCEPTION"]);
  });

  test("parsePipelinePccArtifacts ignores corrupt JSON gracefully", () => {
    const parsed = parsePipelinePccArtifacts({
      specReport: "{bad json",
      mutationReport: JSON.stringify({ killed: 9, total: 10, killPct: 90 }),
    });
    expect(parsed.specReport).toBeUndefined();
    expect(parsed.mutationReport?.killPct).toBe(90);
  });

  test("loadCegarRepairDirective loads prior mechanical proof failures and live SatisFix signals", async () => {
    const files: Record<string, string> = {
      "/art/pcc-report.json": JSON.stringify({
        gates: [
          { id: "G1_FORMAL_SPEC", passed: true, detail: "ok" },
          { id: "G5_SHADOW_TWIN", passed: false, detail: "equivalence 91% < 100%" },
        ],
      }),
      "/art/formal-proof.json": JSON.stringify({
        theorems: [{ id: "BUDGET-001", status: "counterexample", counterexample: "spent=105" }],
      }),
      "/art/spec-report.json": JSON.stringify({
        satisfiable: false,
        contradictingReqIds: ["REQ-001", "REQ-002"],
      }),
      "/art/shadow-report.json": JSON.stringify({ unexpectedDrifts: 2 }),
    };
    const directive = await loadCegarRepairDirective(
      "/art",
      "+++ b/foo.test.ts\n+test.skip('x', () => {});\n",
      async (p) => (p in files ? { ok: true, value: files[p] } : { ok: false }),
    );
    expect(directive).toContain("G5_SHADOW_TWIN");
    expect(directive).toContain("BUDGET-001: spent=105");
    expect(directive).toContain("REQ-001");
    expect(directive).toContain("skipped_test");
    expect(directive).toContain("2 unexpected Shadow Twin");
  });
});
