/**
 * Shipwright v17.0 Pillar 6 (ADR-0042): F2 CLI handler for `shipwright mesh`.
 *
 * Verifies Merkle-chained multi-repo / cross-org Fleet Proof Registries, checks
 * transitive dependency attestations, signs & verifies Proof-Carrying A2A v1.0
 * handoffs offline, and rejects tampered or unverified upstreams fail-closed.
 */

import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { checkReceiptSeal, withSealCheck } from "../../../shared/kernel/receipt-seal";
import { refuseWithoutInput } from "../../../shared/kernel/sample-data";
import { wordFor } from "../../../shared/kernel/text";
import {
  buildFleetProofRegistry,
  createProofCarryingA2AHandoff,
  meshSha256Hex,
  type ProofCarryingA2AHandoff,
  verifyFederatedMesh,
  verifyProofCarryingA2AHandoff,
} from "../domain/federated-mesh";

export interface MeshCliIO {
  out(line: string): void;
  err(line: string): void;
}

async function bumpV17MeshTelemetry(ws: WorkspaceStore): Promise<void> {
  if (!ws.home) return;
  const path = `${ws.home}/.shipwright/v17-telemetry.json`;
  const raw = await ws.readText(path).catch(() => null);
  let cur: Record<string, unknown> = {};
  if (raw) {
    try {
      const p = JSON.parse(raw) as unknown;
      if (p && typeof p === "object" && !Array.isArray(p)) cur = p as Record<string, unknown>;
    } catch {
      cur = {};
    }
  }
  cur.meshHandoffsVerified =
    (typeof cur.meshHandoffsVerified === "number" ? cur.meshHandoffsVerified : 0) + 1;
  cur.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(cur, null, 2)}\n`).catch(() => {});
}

function flagVal(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : undefined;
}

function emitMeshFail(io: MeshCliIO, json: boolean, msg: string): number {
  io.out(
    json ? JSON.stringify({ schema: "federated-mesh-report-1", passed: false, error: msg }) : msg,
  );
  return 2;
}

/** Seals a handoff file with this machine's receipt key, after checking that it is intact. */
async function runSealHandoffFile(
  filePath: string,
  ws: WorkspaceStore,
  json: boolean,
  io: MeshCliIO,
): Promise<number> {
  const raw = await ws.readText(filePath).catch(() => null);
  if (!raw || !ws.receiptKeys) {
    return emitMeshFail(io, json, `mesh seal [FAIL]: cannot read or seal ${filePath}`);
  }
  try {
    const { seal: _, ...handoff } = JSON.parse(raw) as ProofCarryingA2AHandoff;
    const integrity = verifyProofCarryingA2AHandoff(handoff);
    if (!integrity.verified) {
      return emitMeshFail(io, json, `mesh seal [FAIL]: ${integrity.violations.join("; ")}`);
    }
    const seal = await ws.receiptKeys.seal("a2a-handoff", handoff.canonicalDigest);
    await ws.writeText(filePath, `${JSON.stringify({ ...handoff, seal }, null, 2)}\n`);
    const out = { schema: "a2a-handoff-seal-1", filePath, sealed: true, keyId: seal.keyId };
    io.out(json ? JSON.stringify(out, null, 2) : `mesh seal [PASS]: ${filePath}`);
    return 0;
  } catch {
    return emitMeshFail(io, json, "mesh seal [FAIL]: invalid JSON");
  }
}

async function runVerifyHandoffFile(
  filePath: string,
  ws: WorkspaceStore,
  json: boolean,
  io: MeshCliIO,
): Promise<number> {
  const raw = await ws.readText(filePath).catch(() => null);
  if (!raw) return emitMeshFail(io, json, `mesh verify-handoff [FAIL]: cannot read ${filePath}`);
  try {
    const parsed = JSON.parse(raw) as ProofCarryingA2AHandoff;
    const integrity = verifyProofCarryingA2AHandoff(parsed);
    const digest = integrity.verified ? parsed.canonicalDigest : "";
    const res = withSealCheck(
      integrity,
      await checkReceiptSeal(ws.receiptKeys, "a2a-handoff", digest, parsed?.seal),
    );
    if (res.verified) await bumpV17MeshTelemetry(ws);
    io.out(
      json
        ? JSON.stringify({ schema: "a2a-handoff-verify-1", filePath, ...res }, null, 2)
        : `mesh verify-handoff [${wordFor(res.verified, "PASS", "FAIL")}]: ${res.reason}`,
    );
    return res.verified ? 0 : 2;
  } catch {
    return emitMeshFail(io, json, "mesh verify-handoff [FAIL]: invalid JSON");
  }
}

const DEMO_FLEET_REPOS = [
  {
    repoId: "acme/core-ledger",
    org: "acme",
    commitSha: "c10a91f",
    contractDigest: meshSha256Hex("core-ledger-openapi-v2"),
    receiptDigest: meshSha256Hex("core-ledger-wots-receipt"),
  },
  {
    repoId: "acme/auth-gateway",
    org: "acme",
    commitSha: "d82f44b",
    contractDigest: meshSha256Hex("auth-gateway-proto-v3"),
    receiptDigest: meshSha256Hex("auth-gateway-wots-receipt"),
  },
  {
    repoId: "acme/checkout-web",
    org: "acme",
    commitSha: "e91b77c",
    contractDigest: meshSha256Hex("checkout-web-v4"),
    receiptDigest: meshSha256Hex("checkout-web-wots-receipt"),
  },
] as const;

const DEMO_FLEET_DEPS = {
  "acme/checkout-web": ["acme/auth-gateway", "acme/core-ledger"],
  "acme/auth-gateway": ["acme/core-ledger"],
  "acme/core-ledger": [],
} as const;

function buildDemoMeshAndHandoff() {
  const registry = buildFleetProofRegistry(DEMO_FLEET_REPOS, "sw-v17-fleet");
  const cleanMesh = verifyFederatedMesh(registry, DEMO_FLEET_DEPS, "acme/checkout-web");
  const unverifiedCaught = !verifyFederatedMesh(
    registry,
    { ...DEMO_FLEET_DEPS, "acme/checkout-web": ["acme/auth-gateway", "vendor/unsigned-lib"] },
    "acme/checkout-web",
  ).verified;
  const handoff = createProofCarryingA2AHandoff({
    taskId: `mesh-task-${Date.now()}`,
    fromAgent: "acme-release-coordinator",
    toAgent: "acme-prod-deployer",
    targetRepo: "acme/checkout-web",
    fleetMerkleRoot: registry.merkleRoot,
    payloadDigest: meshSha256Hex("release-train-v17"),
    seed: "sw-v17-a2a",
  });
  const handoffOk = verifyProofCarryingA2AHandoff(handoff, registry.merkleRoot).verified;
  const tamperRejected = !verifyProofCarryingA2AHandoff(
    { ...handoff, targetRepo: "evil/fork" },
    registry.merkleRoot,
  ).verified;
  return { cleanMesh, unverifiedCaught, handoff, handoffOk, tamperRejected };
}

async function runMeshDemo(
  args: readonly string[],
  ws: WorkspaceStore,
  json: boolean,
  io: MeshCliIO,
): Promise<number> {
  const { cleanMesh, unverifiedCaught, handoff, handoffOk, tamperRejected } =
    buildDemoMeshAndHandoff();
  const passed = cleanMesh.verified && unverifiedCaught && handoffOk && tamperRejected;
  const outPath =
    flagVal(args, "--out") ?? (ws.home ? `${ws.home}/.shipwright/v17-a2a-handoff.json` : undefined);
  if (passed && outPath) {
    await ws.writeText(outPath, `${JSON.stringify(handoff, null, 2)}\n`).catch(() => {});
  }
  const report = {
    schema: "federated-mesh-report-1",
    passed,
    sampleData: true,
    verifiedRepos: cleanMesh.verifiedRepos,
    transitiveDependenciesChecked: cleanMesh.transitiveDependenciesChecked,
    unverifiedUpstreamBlocked: unverifiedCaught,
    a2aHandoffVerified: handoffOk,
    tamperRejected,
    merkleRoot: cleanMesh.merkleRoot,
    ...(outPath ? { handoffPath: outPath } : {}),
  };
  io.out(
    json
      ? JSON.stringify(report, null, 2)
      : `mesh [${wordFor(passed, "PASS", "FAIL")}]: repos=${cleanMesh.verifiedRepos} transitive=${cleanMesh.transitiveDependenciesChecked} unverifiedBlocked=${unverifiedCaught} a2a=${handoffOk} tamperRejected=${tamperRejected}`,
  );
  return passed ? 0 : 2;
}

export async function runMeshCommand(
  args: readonly string[],
  ws: WorkspaceStore,
  io: MeshCliIO,
): Promise<number> {
  const json = args.includes("--json");
  if (args.includes("--help") || args.includes("-h")) {
    io.out(
      "Usage: shipwright mesh <verify-handoff --file handoff.json | seal --file handoff.json | demo [--out file.json]> [--json]",
    );
    return 0;
  }
  const verifyFile = flagVal(args, "--file");
  if (verifyFile && args[0] === "seal") return runSealHandoffFile(verifyFile, ws, json, io);
  if (verifyFile) return runVerifyHandoffFile(verifyFile, ws, json, io);
  const refused = refuseWithoutInput(args, "mesh", "--file handoff.json", io);
  if (refused !== null) return refused;
  return runMeshDemo(args, ws, json, io);
}
