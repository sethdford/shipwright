/**
 * Shipwright v16.0 Pack 6 (ADR-0041): Pure F1 AI/ML Model Ops Release Gate &
 * Regulated Compliance Evidence Bundle (SOC 2, ISO 27001, HIPAA, Financial Ledger Z3).
 *
 * Enforces Honesty Lock (zero silent arm drops, zero holdout contamination, paired
 * sign-test superiority, p99 latency & cost caps), compiles Z3 QF_LIA double-entry
 * financial conservation-of-value proofs, and signs offline-verifiable WOTS-SHA256-w16
 * compliance evidence bundles mapped to SOC 2 / ISO 27001 / HIPAA controls.
 */

import type { ReceiptSeal } from "../../../shared/kernel/receipt-seal";
import { sha256Hex } from "../../../shared/kernel/sha256";
import { solverAnswer } from "../../../shared/kernel/solver";
import { signWots, type WotsSignature, wotsProblems } from "../../../shared/kernel/wots";

export interface MlReleaseCandidate {
  readonly modelId: string;
  readonly baselineArms: readonly string[];
  readonly candidateArms: readonly string[];
  readonly holdoutContaminationRate: number;
  readonly pairedWins: number;
  readonly pairedLosses: number;
  readonly p99LatencyMs: number;
  readonly maxP99LatencyMs: number;
  readonly costPer1kCents: number;
  readonly maxCostPer1kCents: number;
}

export interface MlReleaseVerdict {
  readonly modelId: string;
  readonly approved: boolean;
  readonly signTestP: number;
  readonly violations: readonly string[];
}

export interface LedgerEntry {
  readonly account: string;
  readonly debitCents: number;
  readonly creditCents: number;
}

export interface ComplianceControlEvidence {
  readonly framework: "SOC2" | "ISO27001" | "HIPAA";
  readonly controlId: string;
  readonly title: string;
  readonly passed: boolean;
  readonly evidenceDigest: string;
}

export interface ComplianceBundleClaims {
  readonly organization: string;
  readonly releaseTag: string;
  readonly mlGatePassed: boolean;
  readonly financialConservationProved: boolean;
  readonly controls: readonly ComplianceControlEvidence[];
}

export interface SignedComplianceBundle extends WotsSignature {
  readonly schema: "compliance-evidence-bundle-v1";
  readonly algorithm: "WOTS-SHA256-w16";
  readonly issuedAt: string;
  readonly claims: ComplianceBundleClaims;
  readonly canonicalDigest: string;
  readonly seal?: ReceiptSeal;
}

export interface Z3ComplianceVerdict {
  readonly verdict: "PROVED_UNSAT" | "COUNTEREXAMPLE_SAT" | "ERROR";
  readonly proved: boolean;
  readonly detail: string;
}

function exactSignTestP(wins: number, losses: number): number {
  const n = wins + losses;
  if (n <= 0) return 1;
  let comb = 1;
  let tail = 0;
  for (let k = 0; k <= n; k++) {
    if (k > 0) comb = (comb * (n - k + 1)) / k;
    if (k >= wins) tail += comb;
  }
  return tail / 2 ** n;
}

/** Fail-closed ML/LLM release gate enforcing Honesty Lock and statistical superiority. */
export function evaluateMlReleaseGate(c: MlReleaseCandidate): MlReleaseVerdict {
  const violations: string[] = [];
  const baseSet = new Set(c.baselineArms);
  const candSet = new Set(c.candidateArms);
  for (const arm of baseSet) {
    if (!candSet.has(arm)) {
      violations.push(`Honesty Lock violation: baseline arm '${arm}' silently dropped.`);
    }
  }
  if (c.baselineArms.length === 0) violations.push("At least one benchmark arm is required.");
  if (c.holdoutContaminationRate > 0) {
    violations.push(`Holdout contamination detected (${c.holdoutContaminationRate}).`);
  }
  const pVal = exactSignTestP(c.pairedWins, c.pairedLosses);
  if (c.pairedWins <= c.pairedLosses || pVal > 0.05) {
    violations.push(
      `Paired superiority not statistically significant (p=${pVal.toFixed(4)} > 0.05).`,
    );
  }
  if (c.p99LatencyMs > c.maxP99LatencyMs) {
    violations.push(`p99 latency ${c.p99LatencyMs}ms > cap ${c.maxP99LatencyMs}ms.`);
  }
  if (c.costPer1kCents > c.maxCostPer1kCents) {
    violations.push(`Cost ${c.costPer1kCents}c/1k > cap ${c.maxCostPer1kCents}c/1k.`);
  }
  return { modelId: c.modelId, approved: violations.length === 0, signTestP: pVal, violations };
}

/** Compiles financial double-entry conservation-of-value proof into Z3 QF_LIA. */
export function compileLedgerConservationSmt(
  entries: readonly LedgerEntry[],
  minAccountBalanceCents: number,
): string {
  const sumDebits = entries.reduce((acc, e) => acc + Math.trunc(e.debitCents), 0);
  const sumCredits = entries.reduce((acc, e) => acc + Math.trunc(e.creditCents), 0);
  return [
    "(set-logic QF_LIA)",
    "(declare-const entry_count Int)",
    "(declare-const sum_debits Int)",
    "(declare-const sum_credits Int)",
    "(declare-const min_balance Int)",
    `(assert (= entry_count ${entries.length}))`,
    `(assert (= sum_debits ${sumDebits}))`,
    `(assert (= sum_credits ${sumCredits}))`,
    `(assert (= min_balance ${Math.trunc(minAccountBalanceCents)}))`,
    "(assert (not (and (> entry_count 0) (= sum_debits sum_credits) (>= sum_debits 0) (>= min_balance 0))))",
    "(check-sat)",
  ].join("\n");
}

export function computeComplianceDigest(c: ComplianceBundleClaims): string {
  const ctrl = c.controls
    .map((x) => `${x.framework}:${x.controlId}:${x.passed}:${x.evidenceDigest}`)
    .join(";");
  return sha256Hex(
    [
      "compliance-evidence-bundle-v1",
      c.organization,
      c.releaseTag,
      String(c.mlGatePassed),
      String(c.financialConservationProved),
      ctrl,
    ].join("|"),
  );
}

export function signComplianceBundle(
  claims: ComplianceBundleClaims,
  seed: string,
  issuedAt = new Date().toISOString(),
): SignedComplianceBundle {
  const canonicalDigest = computeComplianceDigest(claims);
  const sig = signWots("cmp", canonicalDigest, seed);
  return {
    schema: "compliance-evidence-bundle-v1",
    algorithm: "WOTS-SHA256-w16",
    issuedAt,
    claims,
    canonicalDigest,
    ...sig,
  };
}

/** Integrity and content only; the caller must also check the seal (ADR-0044). */
export function verifyComplianceBundle(bundle: SignedComplianceBundle): {
  readonly verified: boolean;
  readonly violations: readonly string[];
} {
  if (!bundle || typeof bundle !== "object") {
    return { verified: false, violations: ["Compliance bundle is not an object."] };
  }
  const violations: string[] = [];
  if (bundle.schema !== "compliance-evidence-bundle-v1" || bundle.algorithm !== "WOTS-SHA256-w16") {
    violations.push("Invalid compliance bundle schema or algorithm.");
  }
  if (!bundle.claims.mlGatePassed) violations.push("ML release gate did not pass.");
  if (!bundle.claims.financialConservationProved) {
    violations.push("Financial conservation-of-value Z3 proof missing.");
  }
  if (bundle.claims.controls.length < 3 || bundle.claims.controls.some((c) => !c.passed)) {
    violations.push("All SOC 2 / ISO 27001 / HIPAA controls must pass.");
  }
  const recomputed = computeComplianceDigest(bundle.claims);
  if (bundle.canonicalDigest !== recomputed) {
    violations.push("canonicalDigest mismatch (tampered compliance evidence).");
  }
  violations.push(...wotsProblems("cmp", bundle, recomputed));
  return { verified: violations.length === 0, violations };
}

export function parseZ3ComplianceVerdict(
  exitCode: number,
  stdout: string,
  stderr: string,
): Z3ComplianceVerdict {
  const first = solverAnswer(stdout);
  if (exitCode === 0 && first === "unsat") {
    return {
      verdict: "PROVED_UNSAT",
      proved: true,
      detail: "Z3 proved double-entry conservation.",
    };
  }
  if (first === "sat") {
    return {
      verdict: "COUNTEREXAMPLE_SAT",
      proved: false,
      detail: stdout.trim().slice(0, 240) || "Z3 found ledger conservation violation.",
    };
  }
  return {
    verdict: "ERROR",
    proved: false,
    detail: (stderr || stdout || `z3 exited ${exitCode}`).trim().slice(0, 200),
  };
}
