/**
 * Shipwright v17.0 Pillar 2 (ADR-0042): Pure F1 Zero-Knowledge Selective-Disclosure
 * Audit Proof Engine (Salted SHA-256 Merkle Commitment + Fiat-Shamir + WOTS-SHA256-w16).
 *
 * Lets organizations prove compliance/security claims (e.g. soc2_passed=true,
 * reachable_high_cves=0, pii_leaks=0, ledger_balanced=true) offline to external
 * auditors WITHOUT disclosing confidential leaves (proprietary SBOM lists, raw
 * customer revenue figures, source diffs, or internal schemas).
 */
import type { ReceiptSeal } from "../../../shared/kernel/receipt-seal";
import { complianceSha256Hex, signDigestWots, type WotsSignatureBundle } from "./compliance-wots";

export interface ZkClaimEntry {
  readonly key: string;
  readonly value: string;
  readonly confidential?: boolean;
}

export interface MerkleSibling {
  readonly position: "left" | "right";
  readonly hash: string;
}

export interface ZkDisclosedClaim {
  readonly key: string;
  readonly value: string;
  readonly salt: string;
  readonly leafIndex: number;
  readonly leafCommitment: string;
  readonly siblings: readonly MerkleSibling[];
}

export interface ZkDisclosureProof {
  readonly schema: "zk-selective-disclosure-v1";
  readonly commitmentScheme: "SALTED-SHA256-MERKLE+FIAT-SHAMIR+WOTS-w16";
  readonly issuedAt: string;
  readonly statementId: string;
  readonly totalLeaves: number;
  readonly redactedLeafCount: number;
  readonly merkleRoot: string;
  readonly fiatShamirChallenge: string;
  readonly disclosures: readonly ZkDisclosedClaim[];
  readonly wotsSignature: WotsSignatureBundle;
  readonly seal?: ReceiptSeal;
}

export const ZK_HASH_RE = /^(?!0{64}$)[0-9a-f]{64}$/;
export const ZK_COMMITMENT_SCHEME = "SALTED-SHA256-MERKLE+FIAT-SHAMIR+WOTS-w16";

export function zkLeafHash(key: string, value: string, salt: string): string {
  return complianceSha256Hex(JSON.stringify(["zk-leaf-v1", key, value, salt]));
}

export function zkNodeHash(left: string, right: string): string {
  return complianceSha256Hex(JSON.stringify(["zk-node-v1", left, right]));
}

export function expectedTreeDepth(totalLeaves: number): number {
  let size = 1;
  let depth = 0;
  while (size < Math.max(1, totalLeaves)) {
    size *= 2;
    depth++;
  }
  return depth;
}

function buildMerkleLevels(leaves: readonly string[]): readonly (readonly string[])[] {
  let size = 1;
  while (size < Math.max(1, leaves.length)) size *= 2;
  const padded = [...leaves];
  while (padded.length < size) {
    padded.push(complianceSha256Hex(`zk-pad:${padded.length}`));
  }
  const levels: string[][] = [padded];
  let cur = padded;
  while (cur.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < cur.length; i += 2) {
      next.push(zkNodeHash(cur[i] ?? "", cur[i + 1] ?? cur[i] ?? ""));
    }
    levels.push(next);
    cur = next;
  }
  return levels;
}

function extractPath(
  levels: readonly (readonly string[])[],
  leafIndex: number,
): readonly MerkleSibling[] {
  const path: MerkleSibling[] = [];
  let idx = leafIndex;
  for (let lvl = 0; lvl < levels.length - 1; lvl++) {
    const row = levels[lvl] ?? [];
    const isRight = idx % 2 === 1;
    const sibIdx = isRight ? idx - 1 : idx + 1;
    path.push({ position: isRight ? "left" : "right", hash: row[sibIdx] ?? "" });
    idx = Math.floor(idx / 2);
  }
  return path;
}

export function computeFiatShamirChallenge(
  statementId: string,
  merkleRoot: string,
  totalLeaves: number,
  disclosures: readonly ZkDisclosedClaim[],
): string {
  const canonical = disclosures.map((d) => [d.leafIndex, d.key, d.value, d.leafCommitment]);
  return complianceSha256Hex(
    JSON.stringify(["zk-fs-v1", statementId, merkleRoot, totalLeaves, canonical]),
  );
}

export function computeRootSigningDigest(
  statementId: string,
  merkleRoot: string,
  challenge: string,
): string {
  return complianceSha256Hex(JSON.stringify(["zk-root-v1", statementId, merkleRoot, challenge]));
}

/** What the seal signs: the signed root (statement, Merkle root, disclosures) plus the issue time. */
export function disclosureSealDigest(p: ZkDisclosureProof): string {
  const challenge = computeFiatShamirChallenge(
    p.statementId,
    p.merkleRoot,
    p.totalLeaves,
    p.disclosures,
  );
  const root = computeRootSigningDigest(p.statementId, p.merkleRoot, challenge);
  return complianceSha256Hex(JSON.stringify(["zk-seal-v1", root, p.issuedAt]));
}

function selectDisclosures(
  claims: readonly ZkClaimEntry[],
  discloseSet: ReadonlySet<string>,
  salts: readonly string[],
  leaves: readonly string[],
  levels: readonly (readonly string[])[],
): readonly ZkDisclosedClaim[] {
  const disclosures: ZkDisclosedClaim[] = [];
  for (let i = 0; i < claims.length; i++) {
    const c = claims[i];
    if (!c || c.confidential || !discloseSet.has(c.key)) continue;
    disclosures.push({
      key: c.key,
      value: c.value,
      salt: salts[i] ?? "",
      leafIndex: i,
      leafCommitment: leaves[i] ?? "",
      siblings: extractPath(levels, i),
    });
  }
  return disclosures;
}

/** Generates a salted Merkle selective-disclosure ZK proof with WOTS-SHA256-w16 root signature. */
export function createZkDisclosureProof(input: {
  readonly statementId: string;
  readonly claims: readonly ZkClaimEntry[];
  readonly discloseKeys: readonly string[];
  readonly witnessSeed: string;
  readonly issuedAt?: string;
}): ZkDisclosureProof {
  const salts = input.claims.map((c, idx) =>
    complianceSha256Hex(JSON.stringify(["zk-salt-v1", input.witnessSeed, idx, c.key])),
  );
  const leaves = input.claims.map((c, idx) => zkLeafHash(c.key, c.value, salts[idx] ?? ""));
  const levels = buildMerkleLevels(leaves);
  const merkleRoot = levels[levels.length - 1]?.[0] ?? "";
  const disclosures = selectDisclosures(
    input.claims,
    new Set(input.discloseKeys),
    salts,
    leaves,
    levels,
  );
  const fiatShamirChallenge = computeFiatShamirChallenge(
    input.statementId,
    merkleRoot,
    input.claims.length,
    disclosures,
  );
  const signDigest = computeRootSigningDigest(input.statementId, merkleRoot, fiatShamirChallenge);
  return {
    schema: "zk-selective-disclosure-v1",
    commitmentScheme: ZK_COMMITMENT_SCHEME,
    issuedAt: input.issuedAt ?? new Date().toISOString(),
    statementId: input.statementId,
    totalLeaves: input.claims.length,
    redactedLeafCount: input.claims.length - disclosures.length,
    merkleRoot,
    fiatShamirChallenge,
    disclosures,
    wotsSignature: signDigestWots(signDigest, `zk-wots:${input.witnessSeed}`),
  };
}
