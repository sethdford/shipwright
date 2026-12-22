import { describe, expect, test } from "bun:test";
import {
  buildFleetProofRegistry,
  createProofCarryingA2AHandoff,
  meshSha256Hex,
  verifyFederatedMesh,
  verifyProofCarryingA2AHandoff,
} from "./federated-mesh";

describe("federated-mesh (v17.0 Pillar 6 — Multi-Repo Proof Mesh & A2A Handoffs)", () => {
  const reg = buildFleetProofRegistry(
    [
      {
        repoId: "acme/core-auth",
        org: "acme",
        commitSha: "aaa111",
        contractDigest: meshSha256Hex("auth-v1"),
        receiptDigest: meshSha256Hex("auth-rcpt"),
      },
      {
        repoId: "acme/checkout-api",
        org: "acme",
        commitSha: "bbb222",
        contractDigest: meshSha256Hex("checkout-v1"),
        receiptDigest: meshSha256Hex("checkout-rcpt"),
      },
    ],
    "mesh-seed-1",
  );

  test("verifies transitive cross-repo proofs and rejects missing upstream repo fail-closed", () => {
    const ok = verifyFederatedMesh(
      reg,
      { "acme/checkout-api": ["acme/core-auth"], "acme/core-auth": [] },
      "acme/checkout-api",
    );
    expect(ok.verified).toBe(true);
    expect(ok.transitiveDependenciesChecked).toBe(2);

    const missingUpstream = verifyFederatedMesh(
      reg,
      { "acme/checkout-api": ["vendor/unverified-sdk"] },
      "acme/checkout-api",
    );
    expect(missingUpstream.verified).toBe(false);
    expect(missingUpstream.violations.some((v) => v.includes("vendor/unverified-sdk"))).toBe(true);
  });

  test("verifies WOTS-signed Proof-Carrying A2A handoff and rejects 1-bit tamper", () => {
    const handoff = createProofCarryingA2AHandoff({
      taskId: "task-901",
      fromAgent: "checkout-orchestrator",
      toAgent: "release-deployer",
      targetRepo: "acme/checkout-api",
      fleetMerkleRoot: reg.merkleRoot,
      payloadDigest: meshSha256Hex("deploy-payload"),
      seed: "a2a-seed-1",
    });
    expect(verifyProofCarryingA2AHandoff(handoff, reg.merkleRoot).verified).toBe(true);
    expect(
      verifyProofCarryingA2AHandoff({ ...handoff, targetRepo: "evil/repo" }, reg.merkleRoot)
        .verified,
    ).toBe(false);
  });
});
