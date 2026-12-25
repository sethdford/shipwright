import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listHitlActions } from "./hitl-control.js";
import { listSreIncidents, triggerSreIncident } from "./sre-triggers.js";

describe("dashboard SRE universal triggers (Wave E2)", () => {
  it("normalizes OTLP SLO breach, suggests rollback_canary, and persists incident log", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sw-sre-dash-"));
    try {
      const rec = await triggerSreIncident(dir, {
        service: "payments-api",
        title: "5xx surge",
        errorRatePct: 22,
        sloThresholdPct: 5,
      });
      expect(rec.source).toBe("otlp_slo");
      expect(rec.severity).toBe("P0");
      expect(rec.mitigationAction).toBe("rollback_canary");
      expect(rec.status).toBe("open");
      expect(rec.fix).toBe("none: SHIPWRIGHT_SRE_ISSUES is off");
      expect(listHitlActions(dir)[0]).toMatchObject({ action: "rollback_canary", status: "suggested" });
      const all = listSreIncidents(dir);
      expect(all).toHaveLength(1);
      expect(all[0]?.id).toBe(rec.id);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("asks for a fix under one task id per incident, and says when that is refused", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sw-sre-dash-"));
    try {
      const asked: string[][] = [];
      const ask = (answer: object) => async (argv: readonly string[]) => {
        asked.push([...argv]);
        return JSON.stringify(answer);
      };
      const filed = { result: { state: "submitted", artifacts: [{ name: "issue", data: { number: 12 } }] } };
      const alert = { service: "payments-api", title: "5xx surge", severity: "P1" };
      expect((await triggerSreIncident(dir, alert, ask(filed))).fix).toBe("issue #12 (submitted)");
      expect((await triggerSreIncident(dir, alert, ask({ error: { message: "too many open tasks" } }))).fix).toBe("none: too many open tasks");
      expect(asked[0]?.[0]).toBe("accept");
      expect(asked[0]?.[1]).toMatch(/^--id=sre-inc-[0-9a-f]{8}-P1$/);
      expect(asked[1]?.[1]).toBe(asked[0]?.[1]);
      const watched = await triggerSreIncident(dir, { title: "slow" }, ask({}));
      expect(watched).toMatchObject({ status: "monitoring", fix: "none: P2 is only watched" });
      expect(asked).toHaveLength(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
