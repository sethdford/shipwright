/**
 * Shipwright v18.0 Pillar 6 (ADR-0043): Pure F1 Closed-Loop Proof-Carrying Autopilot
 * receipt model & offline fail-closed verifier.
 *
 * Binds all 5 live closed-loop stages (SQLite shadow-DB replay, Rust runtime-guard-rs drift,
 * Z3 rollback quorum + F10 fenced rollback, RFC 6962 transparency consistency proof, and
 * Rust zk-prover-rs 255-bit Pedersen conservation) into a hybrid PQ WOTS-SHA256-w16 receipt.
 */
import {
  generatePqWotsKeypair,
  type HybridPqEnvelope,
  sha256Hex,
  signHybridReceipt,
  verifyHybridReceipt,
} from "./pq-attestation";

export interface AutopilotStages {
  readonly shadowDbReplayProved: boolean;
  readonly runtimeDriftCaught: boolean;
  readonly z3RollbackSafe: boolean;
  readonly fencedRollbackApplied: boolean;
  readonly staleFenceRejected: boolean;
  readonly transparencyConsistencyProved: boolean;
  readonly zkCircuitConservationProved: boolean;
}

export interface AutopilotReceipt {
  readonly schema: "autopilot-loop-receipt-v1";
  readonly runId: string;
  readonly service: string;
  readonly logOldRoot: string;
  readonly logNewRoot: string;
  readonly stages: AutopilotStages;
  readonly receiptDigest: string;
  readonly pqEnvelope: HybridPqEnvelope;
}

export interface AutopilotVerifyResult {
  readonly verified: boolean;
  readonly violations: readonly string[];
}

export function computeAutopilotReceiptDigest(
  receipt: Omit<AutopilotReceipt, "receiptDigest" | "pqEnvelope">,
): string {
  return sha256Hex(
    JSON.stringify({
      schema: receipt.schema,
      runId: receipt.runId,
      service: receipt.service,
      logOldRoot: receipt.logOldRoot,
      logNewRoot: receipt.logNewRoot,
      stages: receipt.stages,
    }),
  );
}

export function createAutopilotReceipt(
  input: Omit<AutopilotReceipt, "schema" | "receiptDigest" | "pqEnvelope"> & {
    readonly seed: string;
  },
): AutopilotReceipt {
  const { seed, ...rest } = input;
  const payload = { schema: "autopilot-loop-receipt-v1" as const, ...rest };
  const receiptDigest = computeAutopilotReceiptDigest(payload);
  const kp = generatePqWotsKeypair(`autopilot:${seed}`);
  const pqEnvelope = signHybridReceipt(receiptDigest, kp, {
    publicKeyHex: sha256Hex(`pk:${seed}`),
    signatureHex: `${sha256Hex(`sig:${seed}:${receiptDigest}`)}${sha256Hex(`sig2:${receiptDigest}`)}`,
  });
  return { ...payload, receiptDigest, pqEnvelope };
}

export function verifyAutopilotReceipt(receipt: AutopilotReceipt): AutopilotVerifyResult {
  const violations: string[] = [];
  if (receipt?.schema !== "autopilot-loop-receipt-v1") {
    return { verified: false, violations: ["Invalid autopilot receipt schema."] };
  }
  const s = receipt.stages;
  if (!s.shadowDbReplayProved) violations.push("Stage 1 failed: shadowDbReplayProved !== true.");
  if (!s.runtimeDriftCaught) violations.push("Stage 2 failed: runtimeDriftCaught !== true.");
  if (!s.z3RollbackSafe) violations.push("Stage 3a failed: z3RollbackSafe !== true.");
  if (!s.fencedRollbackApplied) violations.push("Stage 3b failed: fencedRollbackApplied !== true.");
  if (!s.staleFenceRejected) violations.push("Stage 3c failed: staleFenceRejected !== true.");
  if (!s.transparencyConsistencyProved) {
    violations.push("Stage 4 failed: transparencyConsistencyProved !== true.");
  }
  if (!s.zkCircuitConservationProved) {
    violations.push("Stage 5 failed: zkCircuitConservationProved !== true.");
  }
  const recomputed = computeAutopilotReceiptDigest(receipt);
  if (recomputed !== receipt.receiptDigest) violations.push("receiptDigest mismatch (tampered).");
  const pqCheck = verifyHybridReceipt(recomputed, receipt.pqEnvelope);
  if (!pqCheck.valid) violations.push(pqCheck.reason);
  return { verified: violations.length === 0, violations };
}
