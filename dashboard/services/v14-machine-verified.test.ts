import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadV14MachineScorecard } from "./v14-machine-verified.js";

describe("v14-machine-verified scorecard service (ADR-0039)", () => {
  it("reports all 6 active v14 Lean 4 & machine-level engines and clamps negative telemetry", () => {
    const dir = mkdtempSync(join(tmpdir(), "sw-v14-card-"));
    try {
      const swDir = join(dir, ".shipwright");
      mkdirSync(swDir, { recursive: true });
      writeFileSync(
        join(swDir, "v14-telemetry.json"),
        JSON.stringify({
          cicProofsChecked: 2,
          leanKernelRuns: 1,
          leanTheoremsProved: 20,
          bitvecProofsCertified: 5,
          lratCertsSynthesized: 1,
          elfBinariesVerified: 3,
          sandboxSelfTestsPassed: 1,
          seccompBpfProved: 1,
          nativeTcbChecks: -4,
          lastUpdatedAt: "2026-12-21T20:20:00.000Z",
        }),
      );
      const card = loadV14MachineScorecard(dir, "14.0.0");
      expect(card.version).toBe("14.0.0");
      expect(card.adr).toBe("ADR-0039");
      expect(card.enginesActive).toBe(6);
      expect(card.totalEngines).toBe(6);
      expect(card.telemetry.leanTheoremsProved).toBe(20);
      expect(card.telemetry.bitvecProofsCertified).toBe(5);
      expect(card.telemetry.nativeTcbChecks).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
