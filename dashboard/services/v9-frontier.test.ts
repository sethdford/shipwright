import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadV9FrontierScorecard } from "./v9-frontier.js";

describe("GET /api/frontier/v9 scorecard service", () => {
  it("reports all 6 Shipwright v9.0 Post-Late-2026-Frontier engines under ADR-0034 and reads live telemetry", () => {
    const home = mkdtempSync(join(tmpdir(), "sw-v9-card-"));
    try {
      const cold = loadV9FrontierScorecard(home, "9.0.0");
      expect(cold.schema).toBe(1);
      expect(cold.version).toBe("9.0.0");
      expect(cold.adr).toBe("ADR-0034");
      expect(cold.enginesActive).toBe(6);
      expect(cold.telemetry.fuzzRuns).toBe(0);
      expect(cold.telemetry.guardsProvedZ3).toBe(0);
      expect(cold.engines.map((e) => e.id)).toEqual([
        "V9_1_SWE_FUZZ",
        "V9_2_HARNESS_TAX",
        "V9_3_EXP_GRAPH",
        "V9_4_VERIFIED_GUARDS",
        "V9_5_COUNTERFACTUAL_TOM",
        "V9_6_ALPHAEVOLVE_EQ",
      ]);

      const swDir = join(home, ".shipwright");
      mkdirSync(swDir, { recursive: true });
      writeFileSync(
        join(swDir, "v9-telemetry.json"),
        JSON.stringify({
          fuzzRuns: 12,
          crashesMinimized: 2,
          harnessAudits: 7,
          expGraphNodes: 19,
          counterfactualReports: 4,
          alphaEvolveSpeedupRatio: 2.5,
          lastUpdatedAt: "2026-12-20T09:00:00Z",
        }),
        "utf8",
      );
      writeFileSync(
        join(swDir, "guard-audit.jsonl"),
        `${JSON.stringify({ verdict: "PROVED_BYPASS_FREE", contractId: "billing" })}\n`,
        "utf8",
      );

      const live = loadV9FrontierScorecard(home, "9.0.0");
      expect(live.telemetry.fuzzRuns).toBe(12);
      expect(live.telemetry.crashesMinimized).toBe(2);
      expect(live.telemetry.harnessAudits).toBe(7);
      expect(live.telemetry.expGraphNodes).toBe(19);
      expect(live.telemetry.guardsProvedZ3).toBe(1);
      expect(live.telemetry.counterfactualReports).toBe(4);
      expect(live.telemetry.alphaEvolveSpeedupRatio).toBe(2.5);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
