/**
 * Shipwright v7.0 Pillar 5 — Proof-Carrying Change (PCC) Merge Kernel.
 * Trusted Computing Base (TCB): strictly < 250 LOC, pure F1 logic. The verdict comes from the proved
 * functions in `verified-core.ts` (ADR-0046), which is its only import.
 * Mechanically verifies all 8 independent proof gates before authorizing zero-human-review merge.
 */

import { patchGuardGate, pccAllowsMerge, proofGate } from "../../../shared/kernel/verified-core";

export const PCC_KERNEL_MAX_LOC = 250;

export type PccGateId =
  | "G1_FORMAL_SPEC"
  | "G2_Z3_PROOFS"
  | "G3_SATISFIX_100"
  | "G4_PATCHGUARD_CVE"
  | "G5_SHADOW_TWIN"
  | "G6_MUTATION_KILL"
  | "G7_REVIEW_EXCEPTION"
  | "G8_SIGNED_RECEIPT"
  | "G9_MACHINE_TCB";

export type PccVerdict =
  "ALLOW_ZERO_HUMAN_MERGE" | "REQUIRE_HUMAN_EXCEPTION" | "REJECT_PROOF_FAILED";

export interface PccBundle {
  readonly schema: 1;
  readonly commitSha: string;
  readonly spec: {
    readonly digest: string;
    readonly satisfiable: boolean;
    readonly specLockPassed: boolean;
    readonly requirementCount: number;
  };
  readonly formalProof: {
    readonly solver: string;
    readonly provedCount: number;
    readonly counterexamples: number;
    readonly vacuousCount: number;
  };
  readonly satisfix: {
    readonly coveragePct: number;
    readonly unboundCount: number;
    readonly failedCount: number;
    readonly satisficingSignals: number;
  };
  readonly patchGuard: {
    readonly exploitsFound: number;
    readonly shallowBypassesFound: number;
    readonly cvesChecked: number;
  };
  readonly shadowTwin: {
    readonly totalReplayed: number;
    readonly equivalencePct: number;
    readonly unexpectedDrifts: number;
  };
  readonly mutation: {
    readonly killed: number;
    readonly total: number;
    readonly killPct: number;
  };
  readonly exception: {
    readonly zeroHumanReviewEligible: boolean;
    readonly humanExceptionApproved: boolean;
    readonly exceptionCount: number;
  };
  readonly attestation: {
    readonly receiptSha256: string;
    readonly signatureVerified: boolean;
    readonly slsaLevel: number;
  };
}

export interface PccPolicy {
  readonly minProvedTheorems: number;
  readonly minEquivalencePct: number;
  readonly minMutationKillPct: number;
  readonly minCvesChecked: number;
  readonly minSlsaLevel: number;
  readonly minShadowSamples: number;
}

export interface PccGateResult {
  readonly id: PccGateId;
  readonly passed: boolean;
  readonly detail: string;
}

export interface PccReport {
  readonly schema: 1;
  readonly verdict: PccVerdict;
  readonly allowZeroHumanMerge: boolean;
  readonly commitSha: string;
  readonly passedCount: number;
  readonly totalGates: number;
  readonly failedGates: readonly PccGateId[];
  readonly gates: readonly PccGateResult[];
  readonly bundleDigest: string;
}

export const DEFAULT_PCC_POLICY: PccPolicy = {
  minProvedTheorems: 6,
  minEquivalencePct: 100,
  minMutationKillPct: 80,
  minCvesChecked: 10,
  minSlsaLevel: 3,
  minShadowSamples: 1,
};

function fnv1aHex(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

function gate(id: PccGateId, passed: boolean, detail: string): PccGateResult {
  return { id, passed, detail };
}

function evaluateCoreGates(b: PccBundle, p: PccPolicy): readonly PccGateResult[] {
  const g1 =
    b.spec.digest.length >= 6 &&
    b.spec.satisfiable &&
    b.spec.specLockPassed &&
    b.spec.requirementCount > 0;
  const f = b.formalProof;
  const g2 = proofGate(f.provedCount, p.minProvedTheorems, f.counterexamples, f.vacuousCount);
  const g3 =
    b.satisfix.coveragePct === 100 &&
    b.satisfix.unboundCount === 0 &&
    b.satisfix.failedCount === 0 &&
    b.satisfix.satisficingSignals === 0;
  const { exploitsFound, shallowBypassesFound, cvesChecked } = b.patchGuard;
  const g4 = patchGuardGate(exploitsFound, shallowBypassesFound, cvesChecked, p.minCvesChecked);
  return [
    gate("G1_FORMAL_SPEC", g1, `digest=${b.spec.digest || "none"} sat=${b.spec.satisfiable}`),
    gate(
      "G2_Z3_PROOFS",
      g2,
      `proved=${b.formalProof.provedCount} cex=${b.formalProof.counterexamples} vacuous=${b.formalProof.vacuousCount}`,
    ),
    gate(
      "G3_SATISFIX_100",
      g3,
      `cov=${b.satisfix.coveragePct}% unbound=${b.satisfix.unboundCount} signals=${b.satisfix.satisficingSignals}`,
    ),
    gate(
      "G4_PATCHGUARD_CVE",
      g4,
      `exploits=${b.patchGuard.exploitsFound} shallow=${b.patchGuard.shallowBypassesFound} cves=${b.patchGuard.cvesChecked}`,
    ),
  ];
}

function evaluateRuntimeGates(b: PccBundle, p: PccPolicy): readonly PccGateResult[] {
  const g5 =
    b.shadowTwin.totalReplayed >= p.minShadowSamples &&
    b.shadowTwin.unexpectedDrifts === 0 &&
    b.shadowTwin.equivalencePct >= p.minEquivalencePct;
  const g6 = b.mutation.total > 0 && b.mutation.killPct >= p.minMutationKillPct;
  const g7 = b.exception.zeroHumanReviewEligible || b.exception.humanExceptionApproved;
  const g8 =
    /^[a-f0-9]{16,64}$/i.test(b.attestation.receiptSha256) &&
    b.attestation.signatureVerified &&
    b.attestation.slsaLevel >= p.minSlsaLevel;
  return [
    gate(
      "G5_SHADOW_TWIN",
      g5,
      `replayed=${b.shadowTwin.totalReplayed} eq=${b.shadowTwin.equivalencePct}% drifts=${b.shadowTwin.unexpectedDrifts}`,
    ),
    gate(
      "G6_MUTATION_KILL",
      g6,
      `kill=${b.mutation.killPct}% (${b.mutation.killed}/${b.mutation.total})`,
    ),
    gate(
      "G7_REVIEW_EXCEPTION",
      g7,
      `eligible=${b.exception.zeroHumanReviewEligible} approved=${b.exception.humanExceptionApproved}`,
    ),
    gate(
      "G8_SIGNED_RECEIPT",
      g8,
      `verified=${b.attestation.signatureVerified} slsa=${b.attestation.slsaLevel}`,
    ),
  ];
}

function verdictFor(allowed: boolean, onlyExceptionFailed: boolean): PccVerdict {
  if (allowed) return "ALLOW_ZERO_HUMAN_MERGE";
  if (onlyExceptionFailed) return "REQUIRE_HUMAN_EXCEPTION";
  return "REJECT_PROOF_FAILED";
}

/** Mechanically verifies all 8 proof gates; zero bypasses, fail-closed. */
export function verifyProofCarryingChange(
  bundle: PccBundle,
  policyOverrides: Partial<PccPolicy> = {},
): PccReport {
  const policy: PccPolicy = { ...DEFAULT_PCC_POLICY, ...policyOverrides };
  const gates = [...evaluateCoreGates(bundle, policy), ...evaluateRuntimeGates(bundle, policy)];
  const failedGates = gates.filter((g) => !g.passed).map((g) => g.id);
  const onlyExceptionFailed = failedGates.length === 1 && failedGates[0] === "G7_REVIEW_EXCEPTION";
  const passed = (id: PccGateId) => gates.some((g) => g.id === id && g.passed);
  const allowed = pccAllowsMerge(
    passed("G1_FORMAL_SPEC"),
    passed("G2_Z3_PROOFS"),
    passed("G3_SATISFIX_100"),
    passed("G4_PATCHGUARD_CVE"),
    passed("G5_SHADOW_TWIN"),
    passed("G6_MUTATION_KILL"),
    passed("G7_REVIEW_EXCEPTION"),
    passed("G8_SIGNED_RECEIPT"),
  );
  const verdict: PccVerdict = verdictFor(allowed, onlyExceptionFailed);
  const gateBits = gates.map((g) => `${g.id}=${g.passed ? 1 : 0}`).join(",");
  const bundleDigest = fnv1aHex(
    `${bundle.commitSha}:${bundle.spec.digest}:${bundle.attestation.receiptSha256}:${gateBits}`,
  );
  return {
    schema: 1,
    verdict,
    allowZeroHumanMerge: allowed,
    commitSha: bundle.commitSha,
    passedCount: gates.length - failedGates.length,
    totalGates: gates.length,
    failedGates,
    gates,
    bundleDigest,
  };
}

/** Creates a valid reference PCC bundle for CLI initialization, demos, and testing. */
export function createReferencePccBundle(
  commitSha = "0000000000000000000000000000000000000000",
): PccBundle {
  return {
    schema: 1,
    commitSha,
    spec: { digest: "eccd4ac4", satisfiable: true, specLockPassed: true, requirementCount: 3 },
    formalProof: { solver: "z3", provedCount: 6, counterexamples: 0, vacuousCount: 0 },
    satisfix: { coveragePct: 100, unboundCount: 0, failedCount: 0, satisficingSignals: 0 },
    patchGuard: { exploitsFound: 0, shallowBypassesFound: 0, cvesChecked: 10 },
    shadowTwin: { totalReplayed: 100, equivalencePct: 100, unexpectedDrifts: 0 },
    mutation: { killed: 18, total: 20, killPct: 90 },
    exception: { zeroHumanReviewEligible: true, humanExceptionApproved: false, exceptionCount: 0 },
    attestation: {
      receiptSha256: "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90",
      signatureVerified: true,
      slsaLevel: 3,
    },
  };
}
