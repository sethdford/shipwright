import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { handleFrontierRoute } from "../routes/frontier.js";
import { listHitlActions, validateHitlRequest } from "./hitl-control.js";

describe("hitl-control and Frontier HITL/SSE routes", () => {
  it("rejects invalid actions, missing reasons, and non-positive issue numbers", () => {
    expect(validateHitlRequest(null).ok).toBe(false);
    expect(validateHitlRequest({ action: "drop_db", reason: "nope" }).ok).toBe(false);
    expect(validateHitlRequest({ action: "approve", reason: "   " }).ok).toBe(false);
    expect(validateHitlRequest({ action: "approve", issue: -3, reason: "ok" }).ok).toBe(false);
  });

  it("persists HITL governance actions and streams SSE trace frames via handleFrontierRoute", async () => {
    const home = mkdtempSync(join(tmpdir(), "sw-hitl-test-"));
    try {
      const postReq = new Request("http://127.0.0.1:8787/api/frontier/hitl", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "rollback_canary", issue: 77, reason: "SLO burn > 5%", actor: "seth" }),
      });
      const postRes = await handleFrontierRoute(postReq, new URL(postReq.url), { home });
      expect(postRes?.status).toBe(201);
      const created = (await postRes?.json()) as { action: string; issue: number; status: string };
      expect(created.action).toBe("rollback_canary");
      expect(created.issue).toBe(77);
      expect(created.status).toBe("recorded");

      expect(listHitlActions(home)).toHaveLength(1);

      const sseReq = new Request("http://127.0.0.1:8787/api/frontier/trace-stream?once=1");
      const sseRes = await handleFrontierRoute(sseReq, new URL(sseReq.url), { home });
      expect(sseRes?.status).toBe(200);
      expect(sseRes?.headers.get("Content-Type")).toContain("text/event-stream");
      const text = await sseRes?.text();
      expect(text).toContain("event: hitl");
      expect(text).toContain("rollback_canary");

      const backendReq = new Request("http://127.0.0.1:8787/api/durability/backend");
      const backendRes = await handleFrontierRoute(backendReq, new URL(backendReq.url), { home });
      expect(backendRes?.status).toBe(200);
      const backend = (await backendRes?.json()) as { mode: string };
      expect(["sqlite", "postgres"]).toContain(backend.mode);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
