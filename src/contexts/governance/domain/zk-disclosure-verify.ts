/**
 * Shipwright v17.0 Pillar 2 (ADR-0042): Pure F1 Fail-Closed Verifier for
 * Zero-Knowledge Selective-Disclosure Audit Proofs.
 */
import { wotsProblems } from "../../../shared/kernel/wots";
import {
  computeFiatShamirChallenge,
  computeRootSigningDigest,
  expectedTreeDepth,
  ZK_COMMITMENT_SCHEME,
  ZK_HASH_RE,
  type ZkDisclosedClaim,
  type ZkDisclosureProof,
  zkLeafHash,
  zkNodeHash,
} from "./zk-disclosure";

export interface ZkVerifyPolicy {
  readonly expectedMerkleRoot?: string;
  readonly trustedPublicKeyHex?: string;
  readonly requiredClaims?: Readonly<Record<string, string>>;
}

export interface ZkVerifyResult {
  readonly verified: boolean;
  readonly disclosedCount: number;
  readonly redactedLeafCount: number;
  readonly merkleRoot: string;
  readonly violations: readonly string[];
}

function walkMerklePathChecked(
  leaf: string,
  leafIndex: number,
  siblings: readonly { readonly position: string; readonly hash: string }[],
  depth: number,
): { readonly ok: boolean; readonly root: string; readonly reason?: string } {
  if (!Array.isArray(siblings) || siblings.length !== depth) {
    return { ok: false, root: "", reason: `expected ${depth} Merkle siblings` };
  }
  let cur = leaf;
  let idx = leafIndex;
  for (let lvl = 0; lvl < siblings.length; lvl++) {
    const s = siblings[lvl];
    const expectedPos = idx % 2 === 1 ? "left" : "right";
    if (!s || typeof s !== "object" || s.position !== expectedPos) {
      return { ok: false, root: "", reason: `sibling[${lvl}] position mismatch for leafIndex` };
    }
    if (typeof s.hash !== "string" || !ZK_HASH_RE.test(s.hash)) {
      return { ok: false, root: "", reason: `sibling[${lvl}] invalid 64-char hex hash` };
    }
    cur = expectedPos === "left" ? zkNodeHash(s.hash, cur) : zkNodeHash(cur, s.hash);
    idx = Math.floor(idx / 2);
  }
  return { ok: true, root: cur };
}

function checkSingleDisclosure(
  d: ZkDisclosedClaim,
  proof: ZkDisclosureProof,
  depth: number,
  seen: Set<number>,
  violations: string[],
): void {
  if (!d || typeof d !== "object" || typeof d.key !== "string" || typeof d.value !== "string") {
    violations.push("Malformed disclosed claim entry.");
    return;
  }
  if (!Number.isSafeInteger(d.leafIndex) || d.leafIndex < 0 || d.leafIndex >= proof.totalLeaves) {
    violations.push(`Invalid leafIndex ${String(d.leafIndex)} for '${d.key}'.`);
    return;
  }
  if (seen.has(d.leafIndex)) violations.push(`Duplicate leafIndex ${d.leafIndex}.`);
  seen.add(d.leafIndex);
  if (typeof d.salt !== "string" || !ZK_HASH_RE.test(d.salt)) {
    violations.push(`Invalid salt for '${d.key}'.`);
  }
  const recomputedLeaf = zkLeafHash(d.key, d.value, String(d.salt ?? ""));
  if (recomputedLeaf !== d.leafCommitment) {
    violations.push(`Leaf commitment mismatch for '${d.key}'.`);
  }
  const walked = walkMerklePathChecked(recomputedLeaf, d.leafIndex, d.siblings, depth);
  if (!walked.ok || walked.root !== proof.merkleRoot) {
    violations.push(
      `Merkle audit path failed for '${d.key}' (${walked.reason ?? "root mismatch"}).`,
    );
  }
}

function checkDisclosures(proof: ZkDisclosureProof, violations: string[]): void {
  if (!Number.isSafeInteger(proof.totalLeaves) || proof.totalLeaves < 1) {
    violations.push("totalLeaves must be a positive safe integer.");
    return;
  }
  if (!Array.isArray(proof.disclosures) || proof.disclosures.length === 0) {
    violations.push("Proof must disclose at least one verifiable claim.");
    return;
  }
  const depth = expectedTreeDepth(proof.totalLeaves);
  const seen = new Set<number>();
  for (const d of proof.disclosures) {
    checkSingleDisclosure(d, proof, depth, seen, violations);
  }
}

function checkPolicyConstraints(
  proof: ZkDisclosureProof,
  policy: ZkVerifyPolicy | undefined,
  violations: string[],
): void {
  if (!policy) return;
  if (policy.expectedMerkleRoot !== undefined && proof.merkleRoot !== policy.expectedMerkleRoot) {
    violations.push("merkleRoot does not match expectedMerkleRoot policy pin.");
  }
  if (
    policy.trustedPublicKeyHex !== undefined &&
    proof.wotsSignature?.wotsPublicKeyHex !== policy.trustedPublicKeyHex
  ) {
    violations.push("WOTS public key does not match trustedPublicKeyHex policy pin.");
  }
  if (policy.requiredClaims) {
    const byKey = new Map((proof.disclosures ?? []).map((d) => [d.key, d.value]));
    for (const [k, expectedVal] of Object.entries(policy.requiredClaims)) {
      if (byKey.get(k) !== expectedVal) {
        violations.push(`Required claim '${k}=${expectedVal}' missing or mismatched.`);
      }
    }
  }
}

function checkProofEnvelope(proof: ZkDisclosureProof, violations: string[]): void {
  if (proof.schema !== "zk-selective-disclosure-v1") violations.push("Invalid ZK proof schema.");
  if (proof.commitmentScheme !== ZK_COMMITMENT_SCHEME) {
    violations.push("Invalid ZK commitmentScheme.");
  }
  if (typeof proof.statementId !== "string" || proof.statementId.length === 0) {
    violations.push("Missing statementId.");
  }
  if (typeof proof.merkleRoot !== "string" || !ZK_HASH_RE.test(proof.merkleRoot)) {
    violations.push("Invalid merkleRoot.");
  }
  const expectedRedacted = (proof.totalLeaves ?? 0) - (proof.disclosures?.length ?? 0);
  if (proof.redactedLeafCount !== expectedRedacted || expectedRedacted < 0) {
    violations.push("redactedLeafCount inconsistent with totalLeaves.");
  }
  const challenge = computeFiatShamirChallenge(
    proof.statementId ?? "",
    proof.merkleRoot ?? "",
    proof.totalLeaves ?? 0,
    Array.isArray(proof.disclosures) ? proof.disclosures : [],
  );
  if (challenge !== proof.fiatShamirChallenge) {
    violations.push("Fiat-Shamir transcript challenge mismatch.");
  }
  const signDigest = computeRootSigningDigest(
    proof.statementId ?? "",
    proof.merkleRoot ?? "",
    challenge,
  );
  violations.push(...wotsProblems("cmp", proof.wotsSignature, signDigest));
}

/** Fail-closed offline verifier for ZkDisclosureProof (Merkle paths + Fiat-Shamir + WOTS + Policy). */
export function verifyZkDisclosureProof(
  proof: ZkDisclosureProof,
  policy?: ZkVerifyPolicy,
): ZkVerifyResult {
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
  checkPolicyConstraints(proof, policy, violations);
  return {
    verified: violations.length === 0,
    disclosedCount: Array.isArray(proof.disclosures) ? proof.disclosures.length : 0,
    redactedLeafCount: typeof proof.redactedLeafCount === "number" ? proof.redactedLeafCount : 0,
    merkleRoot: typeof proof.merkleRoot === "string" ? proof.merkleRoot : "",
    violations,
  };
}
