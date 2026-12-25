import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadAutonomyV5Scorecard } from "./autonomy-scorecard.js";
import { triggerSreIncident } from "./sre-triggers.js";

describe("v5 autonomy scorecard service (Wave E6)", () => {
  it("counts only the pillars that left a record", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sw-v5-scorecard-"));
    try {
      expect(loadAutonomyV5Scorecard(dir).activePillars).toBe(0);
      await triggerSreIncident(dir, {
        service: "api",
        title: "Latency spike",
        errorRatePct: 14,
        sloThresholdPct: 5,
      });
      const card = loadAutonomyV5Scorecard(dir);
      expect(card.version).toBe("5.0");
      expect(card.activePillars).toBe(1);
      expect(card.installedPillars).toBe(5);
      expect(card.sreIncidentsTotal).toBe(1);
      expect(card.sreFixIssuesCount).toBe(0);
      expect(card.pillars).toHaveLength(5);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
