/**
 * Shipwright v17.0 Pillar 6 (ADR-0042): Pure F1 Federated Multi-Repo / Cross-Org
 * Proof-Carrying Mesh (Merkle-Chained Fleet Proof Registry + Transitive Dependency
 * Verifier + Signed Proof-Carrying A2A v1.0 Handoffs).
 */
import { byCodeUnit } from "../../../shared/kernel/order";
import type { ReceiptSeal } from "../../../shared/kernel/receipt-seal";
import { meshSha256Hex, signMeshWots, verifyMeshWots } from "./mesh-crypto";

export { meshSha256Hex };

export interface FleetRepoEnvelope {
  readonly repoId: string;
  readonly org: string;
  readonly commitSha: string;
  readonly contractDigest: string;
  readonly receiptDigest: string;
  readonly prevHash: string;
  readonly entryHash: string;
  readonly wotsPublicKeyHex: string;
  readonly wotsPublicKeyChains: readonly string[];
  readonly wotsSignatureChains: readonly string[];
}

export interface FleetProofRegistry {
  readonly schema: "fleet-proof-registry-v1";
  readonly entries: readonly FleetRepoEnvelope[];
  readonly merkleRoot: string;
}

export interface ProofCarryingA2AHandoff {
  readonly schema: "a2a-proof-handoff-v1";
  readonly taskId: string;
  readonly fromAgent: string;
  readonly toAgent: string;
  readonly targetRepo: string;
  readonly fleetMerkleRoot: string;
  readonly payloadDigest: string;
  readonly canonicalDigest: string;
  readonly wotsPublicKeyHex: string;
  readonly wotsPublicKeyChains: readonly string[];
  readonly wotsSignatureChains: readonly string[];
  readonly seal?: ReceiptSeal;
}

export interface MeshVerificationReport {
  readonly verified: boolean;
  readonly verifiedRepos: number;
  readonly transitiveDependenciesChecked: number;
  readonly blastRadiusRepos: readonly string[];
  readonly merkleRoot: string;
  readonly violations: readonly string[];
}

function computeEntryHash(e: {
  readonly repoId: string;
  readonly org: string;
  readonly commitSha: string;
  readonly contractDigest: string;
  readonly receiptDigest: string;
  readonly prevHash: string;
}): string {
  return meshSha256Hex(
    `fleet-entry-v1|${e.repoId}|${e.org}|${e.commitSha}|${e.contractDigest}|${e.receiptDigest}|${e.prevHash}`,
  );
}

/** Builds a Merkle-chained, WOTS-signed Fleet Proof Registry across multiple repos/orgs. */
export function buildFleetProofRegistry(
  repos: readonly {
    readonly repoId: string;
    readonly org: string;
    readonly commitSha: string;
    readonly contractDigest: string;
    readonly receiptDigest: string;
  }[],
  seedPrefix: string,
): FleetProofRegistry {
  const entries: FleetRepoEnvelope[] = [];
  let prevHash = "0".repeat(64);
  for (const r of repos) {
    const entryHash = computeEntryHash({ ...r, prevHash });
    const sig = signMeshWots(entryHash, `${seedPrefix}:${r.repoId}`);
    entries.push({ ...r, prevHash, entryHash, ...sig });
    prevHash = entryHash;
  }
  const merkleRoot = meshSha256Hex(`fleet-root-v1|${entries.map((e) => e.entryHash).join(":")}`);
  return { schema: "fleet-proof-registry-v1", entries, merkleRoot };
}

function auditRegistryChain(
  registry: FleetProofRegistry,
  violations: string[],
): { readonly validRepos: ReadonlyMap<string, FleetRepoEnvelope>; readonly root: string } {
  const validRepos = new Map<string, FleetRepoEnvelope>();
  let expectedPrev = "0".repeat(64);
  for (const e of registry.entries ?? []) {
    if (e.prevHash !== expectedPrev) violations.push(`Hash chain break at '${e.repoId}'.`);
    const recomputed = computeEntryHash(e);
    if (recomputed !== e.entryHash) violations.push(`Tampered entryHash at '${e.repoId}'.`);
    if (
      !verifyMeshWots(recomputed, e.wotsPublicKeyHex, e.wotsPublicKeyChains, e.wotsSignatureChains)
    ) {
      violations.push(`Invalid WOTS-SHA256-w16 signature for '${e.repoId}'.`);
    } else {
      validRepos.set(e.repoId, e);
    }
    expectedPrev = e.entryHash;
  }
  const root = meshSha256Hex(
    `fleet-root-v1|${(registry.entries ?? []).map((e) => e.entryHash).join(":")}`,
  );
  if (root !== registry.merkleRoot) violations.push("Fleet registry merkleRoot mismatch.");
  return { validRepos, root };
}

/** Verifies the hash-chained Fleet Proof Registry, WOTS signatures, and transitive dependency graph. */
export function verifyFederatedMesh(
  registry: FleetProofRegistry,
  dependencies: Readonly<Record<string, readonly string[]>>,
  targetRepo: string,
): MeshVerificationReport {
  const violations: string[] = [];
  const { validRepos, root } = auditRegistryChain(registry, violations);
  const visited = new Set<string>();
  const queue: string[] = [targetRepo];
  while (queue.length > 0) {
    const cur = queue.shift() ?? "";
    if (!cur || visited.has(cur)) continue;
    visited.add(cur);
    if (!validRepos.has(cur)) {
      violations.push(`Transitive repo '${cur}' lacks verified proof receipt.`);
    }
    for (const dep of dependencies[cur] ?? []) queue.push(dep);
  }
  return {
    verified: violations.length === 0,
    verifiedRepos: validRepos.size,
    transitiveDependenciesChecked: visited.size,
    blastRadiusRepos: [...visited].sort(byCodeUnit),
    merkleRoot: root,
    violations,
  };
}

/** Creates a WOTS-signed Proof-Carrying A2A v1.0 handoff bound to the Fleet Merkle root. */
export function createProofCarryingA2AHandoff(input: {
  readonly taskId: string;
  readonly fromAgent: string;
  readonly toAgent: string;
  readonly targetRepo: string;
  readonly fleetMerkleRoot: string;
  readonly payloadDigest: string;
  readonly seed: string;
}): ProofCarryingA2AHandoff {
  const canonicalDigest = meshSha256Hex(
    `a2a-handoff-v1|${input.taskId}|${input.fromAgent}|${input.toAgent}|${input.targetRepo}|${input.fleetMerkleRoot}|${input.payloadDigest}`,
  );
  const sig = signMeshWots(canonicalDigest, input.seed);
  return {
    schema: "a2a-proof-handoff-v1",
    taskId: input.taskId,
    fromAgent: input.fromAgent,
    toAgent: input.toAgent,
    targetRepo: input.targetRepo,
    fleetMerkleRoot: input.fleetMerkleRoot,
    payloadDigest: input.payloadDigest,
    canonicalDigest,
    ...sig,
  };
}

/** Integrity only; the caller must also check the seal (ADR-0044). */
export function verifyProofCarryingA2AHandoff(
  handoff: ProofCarryingA2AHandoff,
  expectedMerkleRoot?: string,
): { readonly verified: boolean; readonly violations: readonly string[] } {
  const violations: string[] = [];
  if (handoff?.schema !== "a2a-proof-handoff-v1") {
    return { verified: false, violations: ["Invalid A2A handoff schema."] };
  }
  if (expectedMerkleRoot && handoff.fleetMerkleRoot !== expectedMerkleRoot) {
    violations.push("A2A handoff fleetMerkleRoot does not match current fleet registry.");
  }
  const recomputed = meshSha256Hex(
    `a2a-handoff-v1|${handoff.taskId}|${handoff.fromAgent}|${handoff.toAgent}|${handoff.targetRepo}|${handoff.fleetMerkleRoot}|${handoff.payloadDigest}`,
  );
  if (recomputed !== handoff.canonicalDigest) {
    violations.push("A2A handoff canonicalDigest mismatch.");
  }
  if (
    !verifyMeshWots(
      recomputed,
      handoff.wotsPublicKeyHex,
      handoff.wotsPublicKeyChains,
      handoff.wotsSignatureChains,
    )
  ) {
    violations.push("A2A handoff WOTS-SHA256-w16 signature invalid.");
  }
  return { verified: violations.length === 0, violations };
}
