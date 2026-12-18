import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { handleFrontierRoute } from "../routes/frontier.js";
import { listHitlActions } from "./hitl-control.js";

describe("OTLP/HTTP ingest collector and autonomous canary SLO rollback", () => {
  it("ingests OTLP resourceSpans and automatically triggers rollback_canary on SLO burn", async () => {
    const home = mkdtempSync(join(tmpdir(), "sw-otlp-test-"));
    try {
      const otlpBody = {
        resourceSpans: [
          {
            resource: { attributes: [{ key: "service.name", value: { stringValue: "checkout-api" } }] },
            scopeSpans: [
              {
                spans: [
                  { name: "POST /charge", status: { code: 2, message: "502 upstream timeout" } },
                  { name: "GET /health", status: { code: 1 } },
                ],
              },
            ],
          },
        ],
      };
      const req = new Request("http://127.0.0.1:8787/api/otlp/v1/traces", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(otlpBody),
      });
      const res = await handleFrontierRoute(req, new URL(req.url), { home });
      expect(res?.status).toBe(202);
      const data = (await res?.json()) as {
        accepted: number;
        canary: { errorRatePct: number; status: string; rollbackRecorded: boolean };
      };
      expect(data.accepted).toBe(2);
      expect(data.canary.errorRatePct).toBe(50);
      expect(data.canary.status).toBe("rollback_triggered");
      expect(data.canary.rollbackRecorded).toBe(true);

      const hitl = listHitlActions(home);
      expect(hitl.some((a) => a.action === "rollback_canary" && a.actor === "otlp-canary-watcher")).toBe(true);

      const statusReq = new Request("http://127.0.0.1:8787/api/otlp/canary-status");
      const statusRes = await handleFrontierRoute(statusReq, new URL(statusReq.url), { home });
      expect(statusRes?.status).toBe(200);
      const status = (await statusRes?.json()) as { status: string; totalSpans: number };
      expect(status.status).toBe("rollback_triggered");
      expect(status.totalSpans).toBe(2);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
