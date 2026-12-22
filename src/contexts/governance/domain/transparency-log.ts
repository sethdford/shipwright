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
import { complianceSha256Hex } from "./compliance-wots";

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

export function rfc6962LeafHash(entry: string): string {
  return complianceSha256Hex(`\x00${entry}`);
}

export function rfc6962NodeHash(left: string, right: string): string {
  return complianceSha256Hex(`\x01${left}${right}`);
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
    leafIndex >= 0 && leafIndex < treeSize ? buildAuditPath(hashes, leafIndex, 0, treeSize) : [];
  return {
    schema: "rfc6962-inclusion-v1",
    leafIndex,
    treeSize,
    leafHash: hashes[leafIndex] ?? "",
    rootHash,
    auditPath,
  };
}

/** Verifies an RFC 6962 §2.1.1 Merkle inclusion proof offline fail-closed. */
export function verifyRfc6962InclusionProof(proof: Rfc6962InclusionProof): boolean {
  if (proof.treeSize <= 0 || proof.leafIndex < 0 || proof.leafIndex >= proof.treeSize) return false;
  let fn = proof.leafIndex;
  let sn = proof.treeSize - 1;
  let r = proof.leafHash;
  for (const p of proof.auditPath) {
    if (sn === 0) return false;
    if ((fn & 1) === 1 || fn === sn) {
      r = rfc6962NodeHash(p, r);
      while (fn !== 0 && (fn & 1) === 0) {
        fn >>= 1;
        sn >>= 1;
      }
    } else {
      r = rfc6962NodeHash(r, p);
    }
    fn >>= 1;
    sn >>= 1;
  }
  return sn === 0 && r === proof.rootHash;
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
    oldSize > 0 && oldSize < newSize ? subproof(hashes, oldSize, 0, newSize, true) : [];
  return {
    schema: "rfc6962-consistency-v1",
    oldSize,
    newSize,
    oldRoot,
    newRoot,
    proofHashes,
  };
}

function isPow2(n: number): boolean {
  return n > 0 && (n & (n - 1)) === 0;
}

/** Verifies an RFC 6962 §2.1.2 Merkle consistency proof offline fail-closed. */
export function verifyRfc6962ConsistencyProof(proof: Rfc6962ConsistencyProof): boolean {
  const { oldSize, newSize, oldRoot, newRoot } = proof;
  if (oldSize <= 0 || newSize < oldSize) return false;
  if (oldSize === newSize) return proof.proofHashes.length === 0 && oldRoot === newRoot;
  const hashes = isPow2(oldSize) ? [oldRoot, ...proof.proofHashes] : [...proof.proofHashes];
  if (hashes.length === 0) return false;
  let fn = oldSize - 1;
  let sn = newSize - 1;
  while ((fn & 1) === 1) {
    fn >>= 1;
    sn >>= 1;
  }
  let fr = hashes[0] ?? "";
  let sr = hashes[0] ?? "";
  for (let i = 1; i < hashes.length; i++) {
    const c = hashes[i] ?? "";
    if (sn === 0) return false;
    if ((fn & 1) === 1 || fn === sn) {
      fr = rfc6962NodeHash(c, fr);
      sr = rfc6962NodeHash(c, sr);
      while (fn !== 0 && (fn & 1) === 0) {
        fn >>= 1;
        sn >>= 1;
      }
    } else {
      sr = rfc6962NodeHash(sr, c);
    }
    fn >>= 1;
    sn >>= 1;
  }
  return sn === 0 && fr === oldRoot && sr === newRoot;
}
