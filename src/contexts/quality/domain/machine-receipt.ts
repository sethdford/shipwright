/**
 * Shipwright v15.0 Pillar 3 (ADR-0040): Pure F1 Machine-Level ProofReceipt builder and integrity
 * check. The WOTS-SHA256-w16 key is made for one receipt and travels inside it, so these functions
 * prove only that a receipt is intact. Who made it is the seal's job (ADR-0044).
 *
 * Cryptographically binds live Lean 4.37.1 proofs, live Lean 4 -> Rust CIC export digest,
 * Z3 QF_BV + 28-step LRAT proof, ELF64 Merkle root, hermetic Linux seccomp-bpf + rlimit
 * verification, and bit-exact native Rust TCB self-attestation into a tamper-evident receipt.
 */

import type { ReceiptSeal } from "../../../shared/kernel/receipt-seal";
import { sha256Hex } from "../../../shared/kernel/sha256";
import { signWots, wotsProblems } from "../../../shared/kernel/wots";

export interface MachineAttestationClaims {
  /** Full commit of the Shipwright checkout the engines ran from; `-dirty` when it had local edits. */
  readonly commitSha: string;
  readonly leanTheoremsAudited: number;
  readonly lean4CicExportSha256: string;
  readonly lean4CicTheoremsRechecked: number;
  readonly tcbBinarySha256: string;
  readonly tcbElfMerkleRoot: string;
  readonly seccompBpfInstructions: number;
  readonly seccompBpfProvedUnsat: boolean;
  readonly rlimitsEnforced: boolean;
  readonly bitBlastLratSteps: number;
}

export interface SignedMachineProofReceipt {
  readonly schema: "machine-proof-receipt-v1";
  readonly algorithm: "WOTS-SHA256-w16";
  readonly issuedAt: string;
  readonly claims: MachineAttestationClaims;
  readonly canonicalDigest: string;
  readonly wotsPublicKeyHex: string;
  readonly wotsPublicKeyChains: readonly string[];
  readonly wotsSignatureChains: readonly string[];
  readonly seal?: ReceiptSeal;
}

export interface MachineReceiptVerifyResult {
  readonly verified: boolean;
  readonly canonicalDigest: string;
  readonly violations: readonly string[];
  readonly reason: string;
}

const NONZERO_SHA_RE = /^(?!0{64}$)[0-9a-f]{64}$/;

/** Canonical deterministic SHA-256 over all v15 machine-level claims. */
export function computeMachineClaimsDigest(claims: MachineAttestationClaims): string {
  const canonical = [
    "machine-proof-receipt-v1",
    claims.commitSha,
    String(claims.leanTheoremsAudited),
    claims.lean4CicExportSha256,
    String(claims.lean4CicTheoremsRechecked),
    claims.tcbBinarySha256,
    claims.tcbElfMerkleRoot,
    String(claims.seccompBpfInstructions),
    String(claims.seccompBpfProvedUnsat),
    String(claims.rlimitsEnforced),
    String(claims.bitBlastLratSteps),
  ].join("|");
  return sha256Hex(canonical);
}

/** Validates minimum security invariants on machine-level attestation claims (fail-closed). */
export function validateMachineClaims(c: MachineAttestationClaims): readonly string[] {
  if (!c || typeof c !== "object") return ["Missing or non-object machine attestation claims."];
  const errs: string[] = [];
  if (typeof c.commitSha !== "string" || !c.commitSha.trim())
    errs.push("commitSha must be non-empty.");
  if (typeof c.leanTheoremsAudited !== "number" || c.leanTheoremsAudited < 25) {
    errs.push(`leanTheoremsAudited (${String(c.leanTheoremsAudited)}) < 25.`);
  }
  if (typeof c.lean4CicExportSha256 !== "string" || !NONZERO_SHA_RE.test(c.lean4CicExportSha256)) {
    errs.push("Invalid lean4CicExportSha256.");
  }
  if (typeof c.lean4CicTheoremsRechecked !== "number" || c.lean4CicTheoremsRechecked < 8) {
    errs.push(`lean4CicTheoremsRechecked (${String(c.lean4CicTheoremsRechecked)}) < 8.`);
  }
  if (typeof c.tcbBinarySha256 !== "string" || !NONZERO_SHA_RE.test(c.tcbBinarySha256)) {
    errs.push("Invalid non-zero tcbBinarySha256.");
  }
  if (typeof c.tcbElfMerkleRoot !== "string" || !NONZERO_SHA_RE.test(c.tcbElfMerkleRoot)) {
    errs.push("Invalid non-zero tcbElfMerkleRoot.");
  }
  if (typeof c.seccompBpfInstructions !== "number" || c.seccompBpfInstructions < 46) {
    errs.push(`seccompBpfInstructions (${String(c.seccompBpfInstructions)}) < 46.`);
  }
  if (c.seccompBpfProvedUnsat !== true) errs.push("seccomp-bpf Z3 QF_BV proof is not unsat.");
  if (c.rlimitsEnforced !== true) errs.push("Hermetic rlimits (RLIMIT_CORE=0) not enforced.");
  if (typeof c.bitBlastLratSteps !== "number" || c.bitBlastLratSteps < 28) {
    errs.push(`bitBlastLratSteps (${String(c.bitBlastLratSteps)}) < 28.`);
  }
  return errs;
}

/** Signs validated machine-level claims with 67-chain WOTS-SHA256-w16 post-quantum attestation. */
export function signMachineProofReceipt(
  claims: MachineAttestationClaims,
  seed: string,
  issuedAt = new Date().toISOString(),
): SignedMachineProofReceipt {
  const canonicalDigest = computeMachineClaimsDigest(claims);
  return {
    schema: "machine-proof-receipt-v1",
    algorithm: "WOTS-SHA256-w16",
    issuedAt,
    claims,
    canonicalDigest,
    ...signWots("mpr", canonicalDigest, seed),
  };
}

/** Integrity only (claims, digest, 67 WOTS chains). Anyone can build a receipt that passes this. */
export function verifyMachineProofReceipt(
  receipt: SignedMachineProofReceipt,
): MachineReceiptVerifyResult {
  if (!receipt || typeof receipt !== "object") {
    return {
      verified: false,
      canonicalDigest: "",
      violations: ["Receipt is not an object."],
      reason: "Receipt is not an object.",
    };
  }
  const violations: string[] = [];
  if (receipt.schema !== "machine-proof-receipt-v1" || receipt.algorithm !== "WOTS-SHA256-w16") {
    violations.push("Invalid receipt schema or signature algorithm.");
  }
  violations.push(...validateMachineClaims(receipt.claims));
  const recomputed =
    receipt.claims && typeof receipt.claims === "object"
      ? computeMachineClaimsDigest(receipt.claims)
      : "";
  if (receipt.canonicalDigest !== recomputed || !recomputed) {
    violations.push("canonicalDigest does not match recomputed claims hash (tampered claims).");
  }
  violations.push(...wotsProblems("mpr", receipt, recomputed));
  const verified = violations.length === 0;
  return {
    verified,
    canonicalDigest: recomputed,
    violations,
    reason: verified
      ? `Machine receipt is intact (digest=${recomputed.slice(0, 12)}).`
      : (violations[0] ?? "Machine receipt verification failed."),
  };
}
