import { describe, expect, test } from "bun:test";
import { parseIncomingAlertWebhook } from "./alert-webhooks";

describe("alert-webhooks (v17.0 Pillar 4 — Alertmanager & PagerDuty v3 ingestion)", () => {
  test("parses Prometheus Alertmanager webhook payload into OpsAlertSignal", () => {
    const am = {
      status: "firing",
      alerts: [
        {
          labels: {
            alertname: "HighP99Latency",
            service: "checkout-api",
            namespace: "production",
            replicas: "6",
          },
          annotations: { observed: "1120", threshold: "400" },
        },
      ],
    };
    const sig = parseIncomingAlertWebhook(am);
    expect(sig?.service).toBe("checkout-api");
    expect(sig?.namespace).toBe("production");
    expect(sig?.currentReplicas).toBe(6);
    expect(sig?.observed).toBe(1120);
  });

  test("parses PagerDuty v3 event webhook into OpsAlertSignal", () => {
    const pd = {
      event: {
        event_type: "incident.triggered",
        data: {
          title: "5xx error rate spike on billing-api",
          service: { summary: "billing-api" },
          namespace: "production",
        },
      },
    };
    const sig = parseIncomingAlertWebhook(pd);
    expect(sig?.service).toBe("billing-api");
    expect(sig?.metric).toBe("error_rate_pct");
  });
});
