/**
 * Shipwright v18.0 Pillar 3 (ADR-0043): Pure F1 RFC 6962 Append-Only Merkle
 * Transparency Log (Exact MTH, Inclusion Proofs & Consistency Proofs oldRoot ⊑ newRoot).
 *
 * Implements exact RFC 6962 §2.1 domain-separated hashing (0x00 leaf / 0x01 interior)
 * and non-power-of-two tree splitting so auditors can mathematically verify:
 *  1. Inclusion: entry `leafIndex` is committed in `treeSize` with `rootHash`.
 *  2. Consistency: tree `oldSize` (`oldRoot`) is a strict append-only prefix of
 *     `newSize` (`newRoot`) — making silent history rewrites or split-views impossible.
 */
import { complianceSha256BytesHex, complianceSha256Hex } from "./compliance-wots";

export interface Rfc6962InclusionProof {
  readonly schema: "rfc6962-inclusion-v1";
  readonly leafIndex: number;
  readonly treeSize: number;
  readonly leafHash: string;
  readonly rootHash: string;
  readonly auditPath: readonly string[];
}

export interface Rfc6962ConsistencyProof {
  readonly schema: "rfc6962-consistency-v1";
  readonly oldSize: number;
  readonly newSize: number;
  readonly oldRoot: string;
  readonly newRoot: string;
  readonly proofHashes: readonly string[];
}

const HEX64_RE = /^[0-9a-f]{64}$/;

function isHex64(v: unknown): v is string {
  return typeof v === "string" && HEX64_RE.test(v);
}

function hexTo32Bytes(hex: string): Uint8Array {
  if (!HEX64_RE.test(hex)) throw new Error("RFC 6962 node hash requires 64 lowercase hex chars.");
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/** Exact RFC 6962 §2.1 leaf hash: SHA-256(0x00 || utf8(entry)). */
export function rfc6962LeafHash(entry: string): string {
  const payload = new TextEncoder().encode(entry);
  const buf = new Uint8Array(1 + payload.length);
  buf[0] = 0x00;
  buf.set(payload, 1);
  return complianceSha256BytesHex(buf);
}

/** Exact RFC 6962 §2.1 interior hash: SHA-256(0x01 || left(32 bytes) || right(32 bytes)). */
export function rfc6962NodeHash(left: string, right: string): string {
  const buf = new Uint8Array(65);
  buf[0] = 0x01;
  buf.set(hexTo32Bytes(left), 1);
  buf.set(hexTo32Bytes(right), 33);
  return complianceSha256BytesHex(buf);
}

function largestPow2LessThan(n: number): number {
  let k = 1;
  while (k * 2 < n) k *= 2;
  return k;
}

/** Computes exact RFC 6962 Merkle Tree Hash MTH(leaves[start..end)). */
export function computeRfc6962SubtreeHash(
  leafHashes: readonly string[],
  start = 0,
  end = leafHashes.length,
): string {
  const n = end - start;
  if (n <= 0) return complianceSha256Hex("");
  if (n === 1) return leafHashes[start] ?? "";
  const k = largestPow2LessThan(n);
  const left = computeRfc6962SubtreeHash(leafHashes, start, start + k);
  const right = computeRfc6962SubtreeHash(leafHashes, start + k, end);
  return rfc6962NodeHash(left, right);
}

/** Computes RFC 6962 root hash over raw entry strings. */
export function computeRfc6962Root(entries: readonly string[]): string {
  return computeRfc6962SubtreeHash(entries.map(rfc6962LeafHash));
}

function buildAuditPath(
  leafHashes: readonly string[],
  m: number,
  start: number,
  end: number,
): string[] {
  const n = end - start;
  if (n <= 1) return [];
  const k = largestPow2LessThan(n);
  if (m < k) {
    return [
      ...buildAuditPath(leafHashes, m, start, start + k),
      computeRfc6962SubtreeHash(leafHashes, start + k, end),
    ];
  }
  return [
    ...buildAuditPath(leafHashes, m - k, start + k, end),
    computeRfc6962SubtreeHash(leafHashes, start, start + k),
  ];
}

/** Generates an RFC 6962 §2.1.1 Merkle inclusion proof for `leafIndex`. */
export function generateRfc6962InclusionProof(
  entries: readonly string[],
  leafIndex: number,
): Rfc6962InclusionProof {
  const hashes = entries.map(rfc6962LeafHash);
  const treeSize = hashes.length;
  const rootHash = computeRfc6962SubtreeHash(hashes);
  const auditPath =
    Number.isSafeInteger(leafIndex) && leafIndex >= 0 && leafIndex < treeSize
      ? buildAuditPath(hashes, leafIndex, 0, treeSize)
      : [];
  return {
    schema: "rfc6962-inclusion-v1",
    leafIndex,
    treeSize,
    leafHash: hashes[leafIndex] ?? "",
    rootHash,
    auditPath,
  };
}

function isValidInclusionShape(proof: Rfc6962InclusionProof): boolean {
  if (!proof || typeof proof !== "object") return false;
  if (proof.schema !== "rfc6962-inclusion-v1") return false;
  if (!Number.isSafeInteger(proof.treeSize) || proof.treeSize <= 0) return false;
  if (!Number.isSafeInteger(proof.leafIndex)) return false;
  if (proof.leafIndex < 0 || proof.leafIndex >= proof.treeSize) return false;
  if (!isHex64(proof.leafHash) || !isHex64(proof.rootHash)) return false;
  return Array.isArray(proof.auditPath) && proof.auditPath.every(isHex64);
}

/** Verifies an RFC 6962 §2.1.1 Merkle inclusion proof offline fail-closed. */
export function verifyRfc6962InclusionProof(proof: Rfc6962InclusionProof): boolean {
  if (!isValidInclusionShape(proof)) return false;
  let fn = BigInt(proof.leafIndex);
  let sn = BigInt(proof.treeSize - 1);
  let r = proof.leafHash;
  for (const p of proof.auditPath) {
    if (sn === 0n) return false;
    if ((fn & 1n) === 1n || fn === sn) {
      r = rfc6962NodeHash(p, r);
      while (fn !== 0n && (fn & 1n) === 0n) {
        fn >>= 1n;
        sn >>= 1n;
      }
    } else {
      r = rfc6962NodeHash(r, p);
    }
    fn >>= 1n;
    sn >>= 1n;
  }
  return sn === 0n && r === proof.rootHash;
}

function subproof(
  leafHashes: readonly string[],
  m: number,
  start: number,
  end: number,
  completeSubtree: boolean,
): string[] {
  const n = end - start;
  if (m === n) {
    return completeSubtree ? [] : [computeRfc6962SubtreeHash(leafHashes, start, end)];
  }
  const k = largestPow2LessThan(n);
  if (m <= k) {
    return [
      ...subproof(leafHashes, m, start, start + k, completeSubtree),
      computeRfc6962SubtreeHash(leafHashes, start + k, end),
    ];
  }
  return [
    ...subproof(leafHashes, m - k, start + k, end, false),
    computeRfc6962SubtreeHash(leafHashes, start, start + k),
  ];
}

/** Generates an RFC 6962 §2.1.2 consistency proof proving oldSize is an append-only prefix of newSize. */
export function generateRfc6962ConsistencyProof(
  entries: readonly string[],
  oldSize: number,
): Rfc6962ConsistencyProof {
  const hashes = entries.map(rfc6962LeafHash);
  const newSize = hashes.length;
  const oldRoot = computeRfc6962SubtreeHash(hashes, 0, oldSize);
  const newRoot = computeRfc6962SubtreeHash(hashes, 0, newSize);
  const proofHashes =
    Number.isSafeInteger(oldSize) && oldSize > 0 && oldSize < newSize
      ? subproof(hashes, oldSize, 0, newSize, true)
      : [];
  return {
    schema: "rfc6962-consistency-v1",
    oldSize,
    newSize,
    oldRoot,
    newRoot,
    proofHashes,
  };
}

function isPow2Big(n: bigint): boolean {
  return n > 0n && (n & (n - 1n)) === 0n;
}

function isValidConsistencyShape(proof: Rfc6962ConsistencyProof): boolean {
  if (!proof || typeof proof !== "object") return false;
  if (proof.schema !== "rfc6962-consistency-v1") return false;
  if (!Number.isSafeInteger(proof.oldSize) || !Number.isSafeInteger(proof.newSize)) return false;
  if (proof.oldSize <= 0 || proof.newSize < proof.oldSize) return false;
  if (!isHex64(proof.oldRoot) || !isHex64(proof.newRoot)) return false;
  return Array.isArray(proof.proofHashes) && proof.proofHashes.every(isHex64);
}

/** Shifts both numbers right for as long as the lowest bit of the first one is `bit`. */
function dropLowBits(fn: bigint, sn: bigint, bit: 0n | 1n): [bigint, bigint] {
  let shift = 0n;
  while (fn >> shift !== 0n && ((fn >> shift) & 1n) === bit) shift += 1n;
  return [fn >> shift, sn >> shift];
}

/** Verifies an RFC 6962 §2.1.2 Merkle consistency proof offline fail-closed. */
export function verifyRfc6962ConsistencyProof(proof: Rfc6962ConsistencyProof): boolean {
  if (!isValidConsistencyShape(proof)) return false;
  const { oldSize, newSize, oldRoot, newRoot } = proof;
  if (oldSize === newSize) return proof.proofHashes.length === 0 && oldRoot === newRoot;
  const hashes = isPow2Big(BigInt(oldSize))
    ? [oldRoot, ...proof.proofHashes]
    : [...proof.proofHashes];
  if (hashes.length === 0) return false;
  let [fn, sn] = dropLowBits(BigInt(oldSize - 1), BigInt(newSize - 1), 1n);
  let [fr = "", sr = fr] = [hashes[0]];
  for (const c of hashes.slice(1)) {
    if (sn === 0n) return false;
    if ((fn & 1n) === 1n || fn === sn) {
      fr = rfc6962NodeHash(c, fr);
      sr = rfc6962NodeHash(c, sr);
      [fn, sn] = dropLowBits(fn, sn, 0n);
    } else {
      sr = rfc6962NodeHash(sr, c);
    }
    fn >>= 1n;
    sn >>= 1n;
  }
  return sn === 0n && fr === oldRoot && sr === newRoot;
}
