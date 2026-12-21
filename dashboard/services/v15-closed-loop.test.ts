import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadV15ClosedLoopScorecard } from "./v15-closed-loop.js";

describe("dashboard v15 closed-loop machine-verified scorecard service (ADR-0040)", () => {
  it("reports all 3 v15 engines active and zero telemetry for clean home", () => {
    const home = mkdtempSync(join(tmpdir(), "sw-v15-clean-"));
    try {
      const card = loadV15ClosedLoopScorecard(home, "15.0.0");
      expect(card.version).toBe("15.0.0");
      expect(card.adr).toBe("ADR-0040");
      expect(card.enginesActive).toBe(3);
      expect(card.totalEngines).toBe(3);
      expect(card.telemetry.lean4CicBridgesVerified).toBe(0);
      expect(card.telemetry.machineReceiptsSigned).toBe(0);
      expect(card.telemetry.lastReceiptDigest).toBeNull();
      expect(card.telemetry.lastReceiptVerifiedOnDisk).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("loads live v15 telemetry counters and validates signed receipt shape on disk", () => {
    const home = mkdtempSync(join(tmpdir(), "sw-v15-live-"));
    try {
      mkdirSync(join(home, ".shipwright"), { recursive: true });
      const digest = "a".repeat(64);
      writeFileSync(
        join(home, ".shipwright", "v15-telemetry.json"),
        JSON.stringify({
          lean4CicBridgesVerified: 2,
          lean4CicTheoremsRechecked: 16,
          cetBinariesAudited: 3,
          hermeticSandboxesVerified: 2,
          machineReceiptsSigned: 1,
          lastReceiptDigest: digest,
          lastUpdatedAt: "2026-12-21T22:00:00.000Z",
        }),
      );
      writeFileSync(
        join(home, ".shipwright", "v15-machine-receipt.json"),
        JSON.stringify({
          schema: "machine-proof-receipt-v1",
          algorithm: "WOTS-SHA256-w16",
          canonicalDigest: digest,
          wotsPublicKeyChains: Array.from({ length: 67 }, () => "b".repeat(64)),
          wotsSignatureChains: Array.from({ length: 67 }, () => "c".repeat(64)),
        }),
      );
      const card = loadV15ClosedLoopScorecard(home);
      expect(card.telemetry.lean4CicBridgesVerified).toBe(2);
      expect(card.telemetry.lean4CicTheoremsRechecked).toBe(16);
      expect(card.telemetry.cetBinariesAudited).toBe(3);
      expect(card.telemetry.hermeticSandboxesVerified).toBe(2);
      expect(card.telemetry.machineReceiptsSigned).toBe(1);
      expect(card.telemetry.lastReceiptDigest).toBe(digest);
      expect(card.telemetry.lastReceiptVerifiedOnDisk).toBe(true);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
