import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadV12SingularityScorecard } from "./v12-singularity.js";

describe("GET /api/frontier/v12 Proof & Causal Glass scorecard service", () => {
  it("reports all 8 Shipwright v12.0 engines under ADR-0037 and reads live telemetry", () => {
    const home = mkdtempSync(join(tmpdir(), "sw-v12-card-"));
    try {
      const cold = loadV12SingularityScorecard(home, "12.0.0");
      expect(cold.schema).toBe(1);
      expect(cold.version).toBe("12.0.0");
      expect(cold.adr).toBe("ADR-0037");
      expect(cold.zeroBashCommands).toBe("100/100");
      expect(cold.enginesActive).toBe(8);
      expect(cold.telemetry.virDocumentsCompiled).toBe(0);

      const swDir = join(home, ".shipwright");
      mkdirSync(swDir, { recursive: true });
      writeFileSync(
        join(swDir, "v12-telemetry.json"),
        JSON.stringify({
          virDocumentsCompiled: 9,
          satisficingBlocked: 3,
          ifcFlowsDenied: 4,
          envelopesComputed: 11,
          causalDiagnoses: 5,
          crdtConflictsCaught: 2,
          offlineReplaysDeterministic: 14,
          ouroborosKernelBlocks: 1,
          lastUpdatedAt: "2026-12-21T16:59:00Z",
        }),
        "utf8",
      );

      const live = loadV12SingularityScorecard(home, "12.0.0");
      expect(live.telemetry.virDocumentsCompiled).toBe(9);
      expect(live.telemetry.ifcFlowsDenied).toBe(4);
      expect(live.telemetry.causalDiagnoses).toBe(5);
      expect(live.telemetry.offlineReplaysDeterministic).toBe(14);
      expect(live.telemetry.ouroborosKernelBlocks).toBe(1);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
