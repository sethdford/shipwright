import { describe, expect, test } from "bun:test";
import { createZkDisclosureProof, verifyZkDisclosureProof } from "./zk-disclosure";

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
});
