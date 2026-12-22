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
import {
  complianceSha256Hex,
  signDigestWots,
  verifyDigestWots,
  type WotsSignatureBundle,
} from "./compliance-wots";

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

export interface ZkVerifyResult {
  readonly verified: boolean;
  readonly disclosedCount: number;
  readonly redactedLeafCount: number;
  readonly merkleRoot: string;
  readonly violations: readonly string[];
}

const HASH_RE = /^(?!0{64}$)[0-9a-f]{64}$/;

function leafHash(key: string, value: string, salt: string): string {
  return complianceSha256Hex(`zk-leaf:${key}=${value}|salt=${salt}`);
}

function nodeHash(left: string, right: string): string {
  return complianceSha256Hex(`zk-node:${left}:${right}`);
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
      next.push(nodeHash(cur[i] ?? "", cur[i + 1] ?? cur[i] ?? ""));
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

function walkMerklePath(leaf: string, siblings: readonly MerkleSibling[]): string {
  let cur = leaf;
  for (const s of siblings) {
    cur = s.position === "left" ? nodeHash(s.hash, cur) : nodeHash(cur, s.hash);
  }
  return cur;
}

function computeFiatShamirChallenge(
  statementId: string,
  merkleRoot: string,
  totalLeaves: number,
  disclosures: readonly ZkDisclosedClaim[],
): string {
  const canonical = disclosures
    .map((d) => `${d.leafIndex}:${d.key}=${d.value}:${d.leafCommitment}`)
    .join("|");
  return complianceSha256Hex(`zk-fs-v1|${statementId}|${merkleRoot}|${totalLeaves}|${canonical}`);
}

function computeRootSigningDigest(
  statementId: string,
  merkleRoot: string,
  challenge: string,
): string {
  return complianceSha256Hex(`zk-root-v1|${statementId}|${merkleRoot}|${challenge}`);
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
  return complianceSha256Hex(`${root}|${p.issuedAt}`);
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
    complianceSha256Hex(`zk-salt:${input.witnessSeed}:${idx}:${c.key}`),
  );
  const leaves = input.claims.map((c, idx) => leafHash(c.key, c.value, salts[idx] ?? ""));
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
    commitmentScheme: "SALTED-SHA256-MERKLE+FIAT-SHAMIR+WOTS-w16",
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

function checkDisclosures(proof: ZkDisclosureProof, violations: string[]): void {
  if (!Array.isArray(proof.disclosures) || proof.disclosures.length === 0) {
    violations.push("Proof must disclose at least one verifiable claim.");
    return;
  }
  const seen = new Set<number>();
  for (const d of proof.disclosures) {
    if (seen.has(d.leafIndex)) violations.push(`Duplicate leafIndex ${d.leafIndex}.`);
    seen.add(d.leafIndex);
    if (!HASH_RE.test(d.salt)) violations.push(`Invalid salt for '${d.key}'.`);
    const recomputedLeaf = leafHash(d.key, d.value, d.salt);
    if (recomputedLeaf !== d.leafCommitment) {
      violations.push(`Leaf commitment mismatch for '${d.key}'.`);
    }
    const reconstructedRoot = walkMerklePath(recomputedLeaf, d.siblings ?? []);
    if (reconstructedRoot !== proof.merkleRoot) {
      violations.push(`Merkle audit path failed for '${d.key}'.`);
    }
  }
}

function checkProofEnvelope(proof: ZkDisclosureProof, violations: string[]): void {
  if (proof.schema !== "zk-selective-disclosure-v1") violations.push("Invalid ZK proof schema.");
  if (!HASH_RE.test(proof.merkleRoot ?? "")) violations.push("Invalid merkleRoot.");
  const expectedRedacted = (proof.totalLeaves ?? 0) - (proof.disclosures?.length ?? 0);
  if (proof.redactedLeafCount !== expectedRedacted || expectedRedacted < 0) {
    violations.push("redactedLeafCount inconsistent with totalLeaves.");
  }
  const challenge = computeFiatShamirChallenge(
    proof.statementId ?? "",
    proof.merkleRoot ?? "",
    proof.totalLeaves ?? 0,
    proof.disclosures ?? [],
  );
  if (challenge !== proof.fiatShamirChallenge) {
    violations.push("Fiat-Shamir transcript challenge mismatch.");
  }
  const signDigest = computeRootSigningDigest(
    proof.statementId ?? "",
    proof.merkleRoot ?? "",
    challenge,
  );
  if (!proof.wotsSignature) {
    violations.push("Missing WOTS-SHA256-w16 root signature.");
  } else {
    violations.push(...verifyDigestWots(proof.wotsSignature, signDigest));
  }
}

/** Integrity only (Merkle paths, transcript, WOTS); the caller must also check the seal (ADR-0044). */
export function verifyZkDisclosureProof(proof: ZkDisclosureProof): ZkVerifyResult {
  if (!proof || typeof proof !== "object") {
    return {
      verified: false,
      disclosedCount: 0,
      redactedLeafCount: 0,
      merkleRoot: "",
      violations: ["Proof is not an object."],
    };
  }
  const violations: string[] = [];
  checkDisclosures(proof, violations);
  checkProofEnvelope(proof, violations);
  return {
    verified: violations.length === 0,
    disclosedCount: proof.disclosures?.length ?? 0,
    redactedLeafCount: proof.redactedLeafCount ?? 0,
    merkleRoot: proof.merkleRoot ?? "",
    violations,
  };
}
