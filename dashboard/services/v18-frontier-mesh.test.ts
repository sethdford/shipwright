import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { loadV18FrontierScorecard } from "./v18-frontier-mesh";

describe("v18-frontier-mesh dashboard service (ADR-0043)", () => {
  test("loads all 6 active v18 Deep-Frontier engines and reads live v18-telemetry.json", () => {
    const dir = mkdtempSync(join(tmpdir(), "sw-v18-dash-"));
    try {
      const empty = loadV18FrontierScorecard(dir, "18.0.0");
      expect(empty.version).toBe("18.0.0");
      expect(empty.adr).toBe("ADR-0043");
      expect(empty.rustTcbBinaries).toBe(6);
      expect(empty.enginesActive).toBe(6);
      expect(empty.telemetry.inductiveProofsPassed).toBe(0);

      const swDir = join(dir, ".shipwright");
      mkdirSync(swDir, { recursive: true });
      writeFileSync(
        join(swDir, "v18-telemetry.json"),
        JSON.stringify({
          inductiveProofsPassed: 2,
          zkCircuitsProved: 3,
          enclaveLogsVerified: 1,
          compositionsProved: 4,
          chaosInvariantsSynthesized: 4,
          autopilotLoopsProved: 1,
          lastUpdatedAt: "2026-12-22T03:00:00.000Z",
        }),
      );
      const card = loadV18FrontierScorecard(dir, "18.0.0");
      expect(card.telemetry.inductiveProofsPassed).toBe(2);
      expect(card.telemetry.zkCircuitsProved).toBe(3);
      expect(card.telemetry.enclaveLogsVerified).toBe(1);
      expect(card.telemetry.compositionsProved).toBe(4);
      expect(card.telemetry.chaosInvariantsSynthesized).toBe(4);
      expect(card.telemetry.autopilotLoopsProved).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
