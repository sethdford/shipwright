import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listSreIncidents, triggerSreIncident } from "./sre-triggers.js";

describe("dashboard SRE universal triggers (Wave E2)", () => {
  it("normalizes OTLP SLO breach, triggers rollback_canary, and persists incident log", () => {
    const dir = mkdtempSync(join(tmpdir(), "sw-sre-dash-"));
    try {
      const rec = triggerSreIncident(dir, {
        service: "payments-api",
        title: "5xx surge",
        errorRatePct: 22,
        sloThresholdPct: 5,
      });
      expect(rec.source).toBe("otlp_slo");
      expect(rec.severity).toBe("P0");
      expect(rec.mitigationAction).toBe("rollback_canary");
      expect(rec.status).toBe("mitigated");
      expect(rec.remediationQueued).toBe(true);
      const all = listSreIncidents(dir);
      expect(all).toHaveLength(1);
      expect(all[0]?.id).toBe(rec.id);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
