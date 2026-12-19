import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadAutonomyV5Scorecard } from "./autonomy-scorecard.js";
import { triggerSreIncident } from "./sre-triggers.js";

describe("v5 autonomy scorecard service (Wave E6)", () => {
  it("reports Level 5 maturity and reflects live SRE incidents", () => {
    const dir = mkdtempSync(join(tmpdir(), "sw-v5-scorecard-"));
    try {
      triggerSreIncident(dir, {
        service: "api",
        title: "Latency spike",
        errorRatePct: 14,
        sloThresholdPct: 5,
      });
      const card = loadAutonomyV5Scorecard(dir);
      expect(card.version).toBe("5.0");
      expect(card.maturityLevel).toBe(5);
      expect(card.scorePct).toBe(100);
      expect(card.sreIncidentsTotal).toBe(1);
      expect(card.sreMitigatedCount).toBe(1);
      expect(card.pillars).toHaveLength(5);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
