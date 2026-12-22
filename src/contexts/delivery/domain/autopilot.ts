/**
 * Shipwright v18.0 Pillar 6 (ADR-0043): Pure F1 Closed-Loop Proof-Carrying Autopilot
 * receipt model & offline fail-closed verifier.
 *
 * Binds all 5 live closed-loop stages (SQLite shadow-DB replay, Rust runtime-guard-rs drift,
 * Z3 rollback quorum + F10 fenced rollback, RFC 6962 transparency consistency proof, and
 * Rust zk-prover-rs 255-bit Pedersen conservation) into one receipt digest, sealed by a trusted key (ADR-0044).
 */
import type { ReceiptSeal } from "../../../shared/kernel/receipt-seal";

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
  readonly seal?: ReceiptSeal;
}

export interface AutopilotVerifyResult {
  readonly verified: boolean;
  readonly violations: readonly string[];
}

/** The hash comes from the caller, so this file stays free of I/O and of other contexts. */
type Sha256Hex = (text: string) => string;

export function computeAutopilotReceiptDigest(
  receipt: Omit<AutopilotReceipt, "receiptDigest" | "seal">,
  sha256Hex: Sha256Hex,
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
  input: Omit<AutopilotReceipt, "schema" | "receiptDigest" | "seal">,
  sha256Hex: Sha256Hex,
): AutopilotReceipt {
  const payload = { schema: "autopilot-loop-receipt-v1" as const, ...input };
  return { ...payload, receiptDigest: computeAutopilotReceiptDigest(payload, sha256Hex) };
}

/** Checks integrity and stages only; the caller must also check the seal (ADR-0044). */
export function verifyAutopilotReceipt(
  receipt: AutopilotReceipt,
  sha256Hex: Sha256Hex,
): AutopilotVerifyResult {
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
  const recomputed = computeAutopilotReceiptDigest(receipt, sha256Hex);
  if (recomputed !== receipt.receiptDigest) violations.push("receiptDigest mismatch (tampered).");
  return { verified: violations.length === 0, violations };
}
