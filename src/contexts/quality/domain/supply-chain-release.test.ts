import { describe, expect, test } from "bun:test";
import { machineSha256Hex } from "./machine-receipt";
import {
  auditSbomAndLockfile,
  signSupplyChainReceipt,
  verifySupplyChainReceipt,
} from "./supply-chain-release";

describe("supply-chain-release (v16.0 Pack 4 — Zero-Trust Supply-Chain & Binary Release)", () => {
  test("verifies pinned SBOM + lockfile and rejects unpinned or vulnerable packages", () => {
    const h1 = machineSha256Hex("zod@3.24.2");
    const h2 = machineSha256Hex("typescript@5.8.3");
    const good = auditSbomAndLockfile(
      [
        { name: "zod", version: "3.24.2", sha256: h1, license: "MIT" },
        { name: "typescript", version: "5.8.3", sha256: h2, license: "Apache-2.0" },
      ],
      { "zod@3.24.2": h1, "typescript@5.8.3": h2 },
      [{ id: "CVE-2026-0001", packageName: "zod", severity: "HIGH", reachable: false }],
    );
    expect(good.safe).toBe(true);
    expect(good.reachableCriticalOrHighCves).toBe(0);

    const bad = auditSbomAndLockfile(
      [{ name: "evil", version: "latest", sha256: h1, license: "MIT" }],
      { "evil@latest": h2 },
      [{ id: "CVE-2026-9999", packageName: "evil", severity: "CRITICAL", reachable: true }],
    );
    expect(bad.safe).toBe(false);
    expect(bad.reachableCriticalOrHighCves).toBe(1);
    expect(bad.violations.length).toBeGreaterThanOrEqual(3);
  });

  test("signs 67-chain WOTS-SHA256-w16 receipt and rejects any tampered claim offline", () => {
    const claims = {
      releaseTag: "v16.0.0",
      sbomSha256: machineSha256Hex("sbom"),
      lockfileSha256: machineSha256Hex("lockfile"),
      packageCount: 12,
      reachableCriticalOrHighCves: 0,
      elfBinarySha256: machineSha256Hex("elf"),
      elfMerkleRoot: machineSha256Hex("merkle"),
      elfHardened: true,
      hermeticSandboxProved: true,
    };
    const signed = signSupplyChainReceipt(claims, "test-seed", "2026-12-22T00:00:00.000Z");
    expect(verifySupplyChainReceipt(signed).verified).toBe(true);

    const tampered = {
      ...signed,
      claims: { ...signed.claims, releaseTag: "v16.0.0-pwned" },
    };
    const res = verifySupplyChainReceipt(tampered);
    expect(res.verified).toBe(false);
    expect(res.violations.some((v) => v.includes("canonicalDigest mismatch"))).toBe(true);
  });
});
