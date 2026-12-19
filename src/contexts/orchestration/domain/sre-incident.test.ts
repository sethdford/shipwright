import { describe, expect, test } from "bun:test";
import {
  buildSreRemediationPlan,
  localizeIncidentRootCause,
  normalizeTriggerPayload,
  planReversibleMitigation,
} from "./sre-incident";

describe("autonomous SRE universal triggers (Wave E2)", () => {
  const now = "2026-12-19T00:00:00.000Z";

  test("normalizes OTLP SLO breach and plans reversible canary rollback with idempotency key", () => {
    const incident = normalizeTriggerPayload(
      {
        service: "checkout-api",
        title: "HTTP 500 spike after canary deploy",
        errorRatePct: 18.5,
        sloThresholdPct: 5,
        stackFrames: ["at chargeCard (src/checkout/charge.ts:42:9)"],
      },
      now,
    );
    expect(incident.source).toBe("otlp_slo");
    expect(incident.severity).toBe("P0");
    expect(incident.affectedPaths).toEqual(["src/checkout/charge.ts"]);
    const plan = planReversibleMitigation(incident);
    expect(plan.action).toBe("rollback_canary");
    expect(plan.reversible).toBe(true);
    expect(plan.fenceRequired).toBe(true);
    expect(plan.idempotencyKey).toContain(incident.fingerprint);
  });

  test("classifies CVE advisory, GitHub CI failure, and PagerDuty triggers", () => {
    const cve = normalizeTriggerPayload({ cve: "CVE-2026-9999", cvss: 9.8, package: "jwt" }, now);
    expect(cve.source).toBe("cve_advisory");
    expect(cve.severity).toBe("P0");
    expect(planReversibleMitigation(cve).action).toBe("quarantine_dependency");

    const ci = normalizeTriggerPayload({ workflow: "Test", repo: "shipwright" }, now);
    expect(ci.source).toBe("github_ci");
    expect(ci.severity).toBe("P1");

    const pd = normalizeTriggerPayload(
      { incident_key: "pd-1", urgency: "low", service: "billing" },
      now,
    );
    expect(pd.source).toBe("pagerduty");
    expect(planReversibleMitigation(pd).action).toBe("disable_feature_flag");
  });

  test("ranks root-cause candidates and synthesizes holdout reproduction test", () => {
    const incident = normalizeTriggerPayload(
      {
        service: "billing",
        title: "Null invoice discount",
        affectedPaths: ["src/billing/discount.ts"],
      },
      now,
    );
    const ranked = localizeIncidentRootCause(incident, [
      "src/billing/discount.ts",
      "src/billing/tax.ts",
      "src/ui/app.ts",
    ]);
    expect(ranked[0]?.path).toBe("src/billing/discount.ts");
    expect(ranked[0]?.signals).toContain("stack_or_payload_match");
    expect(ranked[0]?.signals).toContain("service_name_affinity");

    const remediation = buildSreRemediationPlan(incident, ["src/billing/discount.ts"]);
    expect(remediation.reproTestPath).toContain(".shipwright/holdouts/sre-");
    expect(remediation.reproTestCode).toContain("bun:test");
    expect(remediation.reproTestCode).toContain("src/billing/discount.ts");
  });
});
