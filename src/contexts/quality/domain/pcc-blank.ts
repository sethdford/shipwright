import type { PccBundle } from "./pcc-kernel";

/** A bundle to fill in: every field says that nothing has been proved yet, so it cannot be allowed. */
export function createBlankPccBundle(commitSha: string): PccBundle {
  return {
    schema: 1,
    commitSha,
    spec: { digest: "", satisfiable: false, specLockPassed: false, requirementCount: 0 },
    formalProof: { solver: "z3", provedCount: 0, counterexamples: 0, vacuousCount: 0 },
    satisfix: { coveragePct: 0, unboundCount: 0, failedCount: 0, satisficingSignals: 0 },
    patchGuard: { exploitsFound: 0, shallowBypassesFound: 0, cvesChecked: 0 },
    shadowTwin: { totalReplayed: 0, equivalencePct: 0, unexpectedDrifts: 0 },
    mutation: { killed: 0, total: 0, killPct: 0 },
    exception: { zeroHumanReviewEligible: false, humanExceptionApproved: false, exceptionCount: 0 },
    attestation: { receiptSha256: "", signatureVerified: false, slsaLevel: 0 },
  };
}
