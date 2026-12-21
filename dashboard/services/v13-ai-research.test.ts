import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadV13ResearchScorecard } from "./v13-ai-research.js";

describe("GET /api/frontier/v13 AI-Research Verified Autonomy scorecard service", () => {
  it("reports all 6 Shipwright v13.0 engines under ADR-0038 and reads live v13 telemetry", () => {
    const home = mkdtempSync(join(tmpdir(), "sw-v13-card-"));
    try {
      const cold = loadV13ResearchScorecard(home, "13.0.0");
      expect(cold.schema).toBe(1);
      expect(cold.version).toBe("13.0.0");
      expect(cold.adr).toBe("ADR-0038");
      expect(cold.enginesActive).toBe(6);
      expect(cold.telemetry.dualKernelChecks).toBe(0);
      expect(cold.telemetry.droBoundsCertified).toBe(0);

      const swDir = join(home, ".shipwright");
      mkdirSync(swDir, { recursive: true });
      writeFileSync(
        join(swDir, "v13-telemetry.json"),
        JSON.stringify({
          specLocksCreated: 2,
          specLocksVerified: 4,
          preregArmsAudited: 3,
          liveGateMutationsKilled: 10,
          liveGateMutationKillRatePct: 100,
          statementProbesRun: 6,
          vacuousSpecsBlocked: 2,
          dualKernelChecks: 3,
          lratProofsVerified: 5,
          debruijnAstChecks: 8,
          invariantProbesPassed: 12,
          autoSpecRepairsSynthesized: 4,
          droBoundsCertified: 7,
          lastUpdatedAt: "2026-12-21T19:00:00Z",
        }),
        "utf8",
      );

      const live = loadV13ResearchScorecard(home, "13.0.0");
      expect(live.telemetry).toEqual({
        specLocksCreated: 2,
        specLocksVerified: 4,
        preregArmsAudited: 3,
        liveGateMutationsKilled: 10,
        liveGateMutationKillRatePct: 100,
        statementProbesRun: 6,
        vacuousSpecsBlocked: 2,
        dualKernelChecks: 3,
        lratProofsVerified: 5,
        debruijnAstChecks: 8,
        invariantProbesPassed: 12,
        autoSpecRepairsSynthesized: 4,
        droBoundsCertified: 7,
        lastUpdatedAt: "2026-12-21T19:00:00Z",
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
