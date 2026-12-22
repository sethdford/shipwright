/**
 * Shipwright v14.0 Pillar 6 (ADR-0039): Pure F1 parser & cross-attestation verifier
 * for the minimal zero-crate native Rust TCB kernel (`native/tcb-kernel-rs`).
 */
import type { Elf64AuditVerdict } from "./binary-verifier";

export interface NativeTcbVerdict {
  readonly verifier: string;
  readonly zeroExternalCrates: boolean;
  readonly zeroJsRuntimeInTcb: boolean;
  readonly sha256Kat: string;
  readonly lean4Mirror: readonly string[];
  readonly total: number;
  readonly tp: number;
  readonly tn: number;
  readonly fp: number;
  readonly fn: number;
  readonly selfSha256: string;
  readonly receiptDigest: string;
  readonly passed: boolean;
}

const SHA256_RE = /^[0-9a-f]{64}$/;
const ALL_ZERO_HASH_RE = /^0{64}$/;
const REQUIRED_LEAN4_MODULES: readonly string[] = [
  "FenceToken",
  "IfcLattice",
  "DroTailCvar",
  "LratSoundness",
];

function isValidNonZeroSha256(h: string): boolean {
  return SHA256_RE.test(h) && !ALL_ZERO_HASH_RE.test(h);
}

function validateTcbCounts(
  raw: Record<string, unknown>,
  lean4Mirror: readonly string[],
  selfSha256: string,
  receiptDigest: string,
): {
  readonly total: number;
  readonly tp: number;
  readonly tn: number;
  readonly fp: number;
  readonly fn: number;
  readonly passed: boolean;
} {
  const total = typeof raw.total === "number" ? raw.total : 0;
  const tp = typeof raw.tp === "number" ? raw.tp : 0;
  const tn = typeof raw.tn === "number" ? raw.tn : 0;
  const fp = typeof raw.fp === "number" ? raw.fp : -1;
  const fn = typeof raw.fn === "number" ? raw.fn : -1;
  const mirrorSet = new Set(lean4Mirror);
  const hasAllModules = REQUIRED_LEAN4_MODULES.every((m) => mirrorSet.has(m));
  const passed =
    raw.PASS === true &&
    raw.zero_external_crates === true &&
    raw.zero_js_runtime_in_tcb === true &&
    raw.sha256_kat === "PASS" &&
    hasAllModules &&
    total >= 8 &&
    tp + tn === total &&
    fp === 0 &&
    fn === 0 &&
    isValidNonZeroSha256(selfSha256) &&
    isValidNonZeroSha256(receiptDigest);
  return { total, tp, tn, fp, fn, passed };
}

/** Strictly parses `tcb-kernel-rs --self-test` JSON (fail-closed on any FP/FN or missing mirror). */
export function parseNativeTcbOutput(stdout: string): NativeTcbVerdict | null {
  try {
    const raw = JSON.parse(stdout.trim()) as Record<string, unknown>;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const selfSha256 = typeof raw.selfSha256 === "string" ? raw.selfSha256 : "";
    const receiptDigest = typeof raw.receiptDigest === "string" ? raw.receiptDigest : "";
    const lean4Mirror = Array.isArray(raw.lean4_mirror)
      ? raw.lean4_mirror.filter((x): x is string => typeof x === "string")
      : [];
    const counts = validateTcbCounts(raw, lean4Mirror, selfSha256, receiptDigest);
    return {
      verifier: typeof raw.verifier === "string" ? raw.verifier : "unknown",
      zeroExternalCrates: raw.zero_external_crates === true,
      zeroJsRuntimeInTcb: raw.zero_js_runtime_in_tcb === true,
      sha256Kat: typeof raw.sha256_kat === "string" ? raw.sha256_kat : "FAIL",
      lean4Mirror,
      ...counts,
      selfSha256,
      receiptDigest,
    };
  } catch {
    return null;
  }
}

/** Verifies bit-exact cross-attestation between `tcb-kernel-rs` self-hash and `binary-verifier-rs` ELF64 audit. */
export function verifyTcbBinaryAttestation(
  tcb: NativeTcbVerdict | null,
  elf: Elf64AuditVerdict | null,
): { readonly attested: boolean; readonly reason: string } {
  if (!tcb?.passed) return { attested: false, reason: "Native TCB kernel self-test did not pass." };
  if (!elf?.passed)
    return { attested: false, reason: "ELF64 binary verification of TCB did not pass." };
  if (tcb.selfSha256 !== elf.binarySha256) {
    return {
      attested: false,
      reason: `TCB selfSha256 (${tcb.selfSha256.slice(0, 12)}) != ELF binarySha256 (${elf.binarySha256.slice(0, 12)}).`,
    };
  }
  return {
    attested: true,
    reason: `Bit-exact TCB binary attestation verified (sha256=${tcb.selfSha256.slice(0, 12)}, merkle=${elf.sectionMerkleRoot.slice(0, 12)}).`,
  };
}
