import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { loadV17FrontierScorecard } from "./v17-frontier-mesh";

describe("v17-frontier-mesh dashboard service", () => {
  test("reports all 6 ADR-0042 frontier engines and parses live v17-telemetry.json", () => {
    const dir = mkdtempSync(join(tmpdir(), "sw-v17-dash-"));
    try {
      const empty = loadV17FrontierScorecard(dir, "17.0.0");
      expect(empty.version).toBe("17.0.0");
      expect(empty.adr).toBe("ADR-0042");
      expect(empty.enginesActive).toBe(6);
      expect(empty.telemetry.protocolProofsPassed).toBe(0);

      mkdirSync(join(dir, ".shipwright"), { recursive: true });
      writeFileSync(
        join(dir, ".shipwright", "v17-telemetry.json"),
        JSON.stringify({
          protocolProofsPassed: 3,
          zkProofsVerified: 2,
          runtimeAttestationsPassed: 4,
          contractsProved: 5,
          meshHandoffsVerified: 1,
          lastUpdatedAt: "2026-12-22T02:00:00.000Z",
        }),
      );
      const seeded = loadV17FrontierScorecard(dir, "17.0.0");
      expect(seeded.telemetry.protocolProofsPassed).toBe(3);
      expect(seeded.telemetry.zkProofsVerified).toBe(2);
      expect(seeded.telemetry.runtimeAttestationsPassed).toBe(4);
      expect(seeded.telemetry.contractsProved).toBe(5);
      expect(seeded.telemetry.meshHandoffsVerified).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
