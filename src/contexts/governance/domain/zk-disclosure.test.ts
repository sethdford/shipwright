import { describe, expect, test } from "bun:test";
import { createZkDisclosureProof } from "./zk-disclosure";
import { verifyZkDisclosureProof } from "./zk-disclosure-verify";

describe("zk-disclosure (v17.0 Pillar 2 — Zero-Knowledge Selective-Disclosure Proofs)", () => {
  const sampleClaims = [
    { key: "soc2_controls_passed", value: "true" },
    { key: "reachable_high_cves", value: "0" },
    { key: "pii_leaks_detected", value: "0" },
    { key: "ledger_balanced", value: "true" },
    { key: "proprietary_revenue_usd", value: "48920000_SECRET", confidential: true },
    { key: "internal_sbom_packages", value: "acme-secret-core@9.1.0", confidential: true },
  ] as const;

  test("verifies disclosed compliance claims offline while leaking zero confidential secrets", () => {
    const proof = createZkDisclosureProof({
      statementId: "audit-2026-q4",
      claims: sampleClaims,
      discloseKeys: ["soc2_controls_passed", "reachable_high_cves", "ledger_balanced"],
      witnessSeed: "seed-zk-1",
    });
    const serialized = JSON.stringify(proof);
    expect(serialized).not.toContain("48920000_SECRET");
    expect(serialized).not.toContain("acme-secret-core");
    expect(serialized).not.toContain("proprietary_revenue_usd");
    expect(proof.redactedLeafCount).toBe(3);

    const res = verifyZkDisclosureProof(proof);
    expect(res.verified).toBe(true);
    expect(res.disclosedCount).toBe(3);
    expect(res.redactedLeafCount).toBe(3);
  });

  test("rejects tampered disclosed claim value or altered Merkle root fail-closed", () => {
    const proof = createZkDisclosureProof({
      statementId: "audit-tamper",
      claims: sampleClaims,
      discloseKeys: ["soc2_controls_passed", "reachable_high_cves"],
      witnessSeed: "seed-zk-2",
    });
    const tampered = {
      ...proof,
      disclosures: proof.disclosures.map((d) =>
        d.key === "reachable_high_cves" ? { ...d, value: "99" } : d,
      ),
    };
    const res = verifyZkDisclosureProof(tampered);
    expect(res.verified).toBe(false);
    expect(res.violations.length).toBeGreaterThanOrEqual(1);
  });

  test("hostile regressions: rejects empty siblings with large totalLeaves, wrong leafIndex bit-path, and mismatched policy pins", () => {
    const proof = createZkDisclosureProof({
      statementId: "audit-hostile",
      claims: sampleClaims,
      discloseKeys: ["soc2_controls_passed"],
      witnessSeed: "seed-zk-hostile",
    });
    // Attempt to forge proof with siblings: [] and merkleRoot = leafCommitment while claiming totalLeaves=1000
    const forgedLeaf = proof.disclosures[0];
    expect(forgedLeaf).toBeDefined();
    if (forgedLeaf) {
      const forgedDepth = verifyZkDisclosureProof({
        ...proof,
        totalLeaves: 1000,
        redactedLeafCount: 999,
        merkleRoot: forgedLeaf.leafCommitment,
        disclosures: [{ ...forgedLeaf, siblings: [] }],
      });
      expect(forgedDepth.verified).toBe(false);

      // Sibling with non-hex hash or wrong position for leafIndex
      const badSibling = verifyZkDisclosureProof({
        ...proof,
        disclosures: [
          {
            ...forgedLeaf,
            siblings: forgedLeaf.siblings.map((s, idx) =>
              idx === 0
                ? { position: s.position === "left" ? "right" : "left", hash: "not-hex" }
                : s,
            ),
          },
        ],
      });
      expect(badSibling.verified).toBe(false);
    }

    // Policy pinning rejects mismatched root / pubkey / required claims
    expect(verifyZkDisclosureProof(proof, { expectedMerkleRoot: "b".repeat(64) }).verified).toBe(
      false,
    );
    expect(verifyZkDisclosureProof(proof, { trustedPublicKeyHex: "c".repeat(64) }).verified).toBe(
      false,
    );
    expect(
      verifyZkDisclosureProof(proof, { requiredClaims: { soc2_controls_passed: "false" } })
        .verified,
    ).toBe(false);
    expect(
      verifyZkDisclosureProof(proof, {
        expectedMerkleRoot: proof.merkleRoot,
        trustedPublicKeyHex: proof.wotsSignature.wotsPublicKeyHex,
        requiredClaims: { soc2_controls_passed: "true" },
      }).verified,
    ).toBe(true);
  });
});
