import { describe, expect, test } from "bun:test";
import {
  createReferencePccBundle,
  PCC_KERNEL_MAX_LOC,
  type PccBundle,
  type PccGateId,
  verifyProofCarryingChange,
} from "./pcc-kernel";

describe("pcc-kernel (v7.0 Pillar 5 — < 250-LOC Proof-Carrying Merge Kernel)", () => {
  test("authorizes ALLOW_ZERO_HUMAN_MERGE when all 8 independent proof gates pass", () => {
    const report = verifyProofCarryingChange(createReferencePccBundle("abc1234"));
    expect(report.verdict).toBe("ALLOW_ZERO_HUMAN_MERGE");
    expect(report.allowZeroHumanMerge).toBe(true);
    expect(report.passedCount).toBe(8);
    expect(report.totalGates).toBe(8);
    expect(report.failedGates).toEqual([]);
  });

  test("returns REQUIRE_HUMAN_EXCEPTION when only G7 review-by-exception requires sign-off", () => {
    const base = createReferencePccBundle("abc1234");
    const bundle: PccBundle = {
      ...base,
      exception: {
        zeroHumanReviewEligible: false,
        humanExceptionApproved: false,
        exceptionCount: 1,
      },
    };
    const report = verifyProofCarryingChange(bundle);
    expect(report.verdict).toBe("REQUIRE_HUMAN_EXCEPTION");
    expect(report.allowZeroHumanMerge).toBe(false);
    expect(report.failedGates).toEqual(["G7_REVIEW_EXCEPTION"]);
  });

  test("fails closed (REJECT_PROOF_FAILED) if any single verification gate is tampered or violated", () => {
    const base = createReferencePccBundle("abc1234");
    const tamperCases: ReadonlyArray<{
      readonly expectedGate: PccGateId;
      readonly bundle: PccBundle;
    }> = [
      {
        expectedGate: "G1_FORMAL_SPEC",
        bundle: { ...base, spec: { ...base.spec, satisfiable: false } },
      },
      {
        expectedGate: "G2_Z3_PROOFS",
        bundle: { ...base, formalProof: { ...base.formalProof, vacuousCount: 1 } },
      },
      {
        expectedGate: "G3_SATISFIX_100",
        bundle: { ...base, satisfix: { ...base.satisfix, unboundCount: 1, coveragePct: 90 } },
      },
      {
        expectedGate: "G4_PATCHGUARD_CVE",
        bundle: { ...base, patchGuard: { ...base.patchGuard, exploitsFound: 1 } },
      },
      {
        expectedGate: "G5_SHADOW_TWIN",
        bundle: { ...base, shadowTwin: { ...base.shadowTwin, unexpectedDrifts: 1 } },
      },
      {
        expectedGate: "G6_MUTATION_KILL",
        bundle: { ...base, mutation: { killed: 5, total: 20, killPct: 25 } },
      },
      {
        expectedGate: "G8_SIGNED_RECEIPT",
        bundle: { ...base, attestation: { ...base.attestation, signatureVerified: false } },
      },
    ];
    for (const tc of tamperCases) {
      const r = verifyProofCarryingChange(tc.bundle);
      expect(r.verdict).toBe("REJECT_PROOF_FAILED");
      expect(r.allowZeroHumanMerge).toBe(false);
      expect(r.failedGates).toContain(tc.expectedGate);
    }
  });

  test("exports TCB LOC bound of 250", () => {
    expect(PCC_KERNEL_MAX_LOC).toBe(250);
  });
});
