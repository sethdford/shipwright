import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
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
      expect(created).toMatchObject({ status: "recorded", outcome: expect.stringContaining("Nothing was rolled back") });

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

  it("each button reaches the run or the brake, and a refusal says why", async () => {
    const home = mkdtempSync(join(tmpdir(), "sw-hitl-test-"));
    const answerRun = vi.fn(async (_verb: string, issue: number) => {
      if (issue === 8) throw new Error("No run of issue #8 is open.");
    });
    const hitl = { answerRun, brake: vi.fn(async () => ({ paused: 2, running: 2 })) };
    const press = async (body: object) => {
      const req = new Request("http://127.0.0.1:8787/api/frontier/hitl", {
        method: "POST",
        body: JSON.stringify({ reason: "use UTC", actor: "seth", ...body }),
      });
      const res = await handleFrontierRoute(req, new URL(req.url), { home, hitl });
      return { code: res?.status, ...((await res?.json()) as { status: string; outcome: string }) };
    };
    try {
      expect(await press({ action: "approve", issue: 7 })).toMatchObject({ code: 201, status: "done" });
      expect(answerRun).toHaveBeenLastCalledWith("approve", 7);
      expect(await press({ action: "request_changes", issue: 7 })).toMatchObject({ code: 201, status: "done" });
      expect(answerRun).toHaveBeenLastCalledWith("message", 7, "use UTC");
      expect(await press({ action: "kill_switch" })).toMatchObject({ code: 201, status: "done" });
      expect(hitl.brake).toHaveBeenCalledWith("seth");
      expect(await press({ action: "approve", issue: 8 })).toMatchObject({ code: 409, outcome: "No run of issue #8 is open." });
      expect(await press({ action: "approve" })).toMatchObject({ code: 409, status: "refused" });
      expect(listHitlActions(home).map((a) => a.status)).toEqual(["refused", "refused", "done", "done", "done"]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
