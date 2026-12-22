import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { loadV16EnterpriseScorecard } from "./v16-enterprise-packs";

describe("v16-enterprise-packs dashboard service", () => {
  test("returns all 6 active Enterprise Domain Pack engines and live telemetry counters", () => {
    const dir = mkdtempSync(join(tmpdir(), "sw-v16-svc-"));
    try {
      const empty = loadV16EnterpriseScorecard(dir, "16.0.0");
      expect(empty.adr).toBe("ADR-0041");
      expect(empty.enginesActive).toBe(6);
      expect(empty.totalEngines).toBe(6);
      expect(empty.telemetry.opsRemediationsProved).toBe(0);

      mkdirSync(join(dir, ".shipwright"), { recursive: true });
      writeFileSync(
        join(dir, ".shipwright", "v16-telemetry.json"),
        JSON.stringify({
          opsRemediationsProved: 2,
          dataPipelinesProved: 3,
          iacPlansProved: 4,
          supplyChainReleasesProved: 1,
          migrationsProved: 2,
          complianceBundlesSigned: 5,
          lastUpdatedAt: "2026-12-22T00:00:00.000Z",
        }),
      );
      const seeded = loadV16EnterpriseScorecard(dir, "16.0.0");
      expect(seeded.telemetry.opsRemediationsProved).toBe(2);
      expect(seeded.telemetry.dataPipelinesProved).toBe(3);
      expect(seeded.telemetry.iacPlansProved).toBe(4);
      expect(seeded.telemetry.supplyChainReleasesProved).toBe(1);
      expect(seeded.telemetry.migrationsProved).toBe(2);
      expect(seeded.telemetry.complianceBundlesSigned).toBe(5);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
