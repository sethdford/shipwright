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

const SHA256_K: readonly number[] = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
const SHA256_H0: readonly number[] = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
];
const NONZERO_SHA_RE = /^(?!0{64}$)[0-9a-f]{64}$/;

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

function sha256Block(h: Uint32Array, view: DataView, off: number): void {
  const w = new Uint32Array(64);
  for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
  for (let i = 16; i < 64; i++) {
    const s0 = rotr(w[i - 15] ?? 0, 7) ^ rotr(w[i - 15] ?? 0, 18) ^ ((w[i - 15] ?? 0) >>> 3);
    const s1 = rotr(w[i - 2] ?? 0, 17) ^ rotr(w[i - 2] ?? 0, 19) ^ ((w[i - 2] ?? 0) >>> 10);
    w[i] = ((w[i - 16] ?? 0) + s0 + (w[i - 7] ?? 0) + s1) >>> 0;
  }
  let [a, b, c, d, e, f, g, hh] = [
    h[0] ?? 0,
    h[1] ?? 0,
    h[2] ?? 0,
    h[3] ?? 0,
    h[4] ?? 0,
    h[5] ?? 0,
    h[6] ?? 0,
    h[7] ?? 0,
  ];
  for (let i = 0; i < 64; i++) {
    const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
    const ch = (e & f) ^ (~e & g);
    const t1 = (hh + s1 + ch + (SHA256_K[i] ?? 0) + (w[i] ?? 0)) >>> 0;
    const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
    const maj = (a & b) ^ (a & c) ^ (b & c);
    const t2 = (s0 + maj) >>> 0;
    hh = g;
    g = f;
    f = e;
    e = (d + t1) >>> 0;
    d = c;
    c = b;
    b = a;
    a = (t1 + t2) >>> 0;
  }
  const vals = [a, b, c, d, e, f, g, hh];
  for (let i = 0; i < 8; i++) h[i] = ((h[i] ?? 0) + (vals[i] ?? 0)) >>> 0;
}

/** Pure F1 FIPS 180-4 SHA-256 hex digest. */
export function machineSha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const totalLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(totalLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(totalLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(totalLen - 4, bitLen >>> 0, false);
  const h = new Uint32Array(SHA256_H0);
  for (let off = 0; off < totalLen; off += 64) sha256Block(h, view, off);
  return Array.from(h, (v) => v.toString(16).padStart(8, "0")).join("");
}

function wotsChain(start: string, steps: number, idx: number): string {
  let cur = start;
  for (let s = 0; s < steps; s++) cur = machineSha256Hex(`mpr-wots:${idx}:${cur}`);
  return cur;
}

function digestToDigits(digestHex: string): readonly number[] {
  const digits: number[] = [];
  let csum = 0;
  for (let i = 0; i < 64; i++) {
    const nib = Number.parseInt(digestHex[i] ?? "0", 16);
    digits.push(nib);
    csum += 15 - nib;
  }
  return [...digits, (csum >>> 8) & 0xf, (csum >>> 4) & 0xf, csum & 0xf];
}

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
  return machineSha256Hex(canonical);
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
  const digits = digestToDigits(canonicalDigest);
  const pubChains: string[] = [];
  const sigChains: string[] = [];
  for (let i = 0; i < 67; i++) {
    const sk = machineSha256Hex(`mpr-sk:${seed}:${i}`);
    const d = digits[i] ?? 0;
    pubChains.push(wotsChain(sk, 15, i));
    sigChains.push(wotsChain(sk, d, i));
  }
  const wotsPublicKeyHex = machineSha256Hex(pubChains.join(":"));
  return {
    schema: "machine-proof-receipt-v1",
    algorithm: "WOTS-SHA256-w16",
    issuedAt,
    claims,
    canonicalDigest,
    wotsPublicKeyHex,
    wotsPublicKeyChains: pubChains,
    wotsSignatureChains: sigChains,
  };
}

function verifyWotsChains(
  receipt: SignedMachineProofReceipt,
  recomputedDigest: string,
): readonly string[] {
  const pub = receipt.wotsPublicKeyChains;
  const sig = receipt.wotsSignatureChains;
  if (!Array.isArray(pub) || !Array.isArray(sig) || pub.length !== 67 || sig.length !== 67) {
    return ["WOTS-SHA256-w16 requires exactly 67 public and signature hash chains."];
  }
  const errs: string[] = [];
  if (machineSha256Hex(pub.join(":")) !== receipt.wotsPublicKeyHex) {
    errs.push("wotsPublicKeyHex mismatch against wotsPublicKeyChains.");
  }
  const digits = digestToDigits(recomputedDigest);
  for (let i = 0; i < 67; i++) {
    const s = sig[i];
    const pk = pub[i];
    if (
      typeof s !== "string" ||
      typeof pk !== "string" ||
      wotsChain(s, 15 - (digits[i] ?? 0), i) !== pk
    ) {
      errs.push(`WOTS-SHA256-w16 chain #${i} signature verification failed.`);
      break;
    }
  }
  return errs;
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
  violations.push(...verifyWotsChains(receipt, recomputed));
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
