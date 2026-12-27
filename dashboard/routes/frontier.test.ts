import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { clearA2ATasks } from "../services/a2a-tasks.js";
import { handleFrontierRoute } from "./frontier.js";

let tempHome: string | undefined;

afterEach(() => {
  clearA2ATasks();
  if (tempHome) rmSync(tempHome, { recursive: true, force: true });
  tempHome = undefined;
});

describe("dashboard frontier routes (A2A v1.0 Agent Card, POST /a2a RPC, /api/roi)", () => {
  it("serves signed Linux Foundation A2A 1.0.0 Agent Card at /.well-known/agent.json", async () => {
    const url = new URL("http://127.0.0.1:8767/.well-known/agent.json");
    const res = await handleFrontierRoute(new Request(url), url, { home: "/tmp/none", version: "4.1.0" });
    expect(res).not.toBeNull();
    expect(res?.status).toBe(200);
    const body = (await res?.json()) as {
      protocolVersion: string;
      url: string;
      rpcEndpoint: string;
      cardIntegrity: { alg: string; digest: string };
      capabilities: { fencedSideEffects: boolean; signedAttestations: boolean };
      skills: Array<{ id: string }>;
    };
    expect(body.protocolVersion).toBe("1.0.0");
    expect(body.url).toBe("http://127.0.0.1:8767");
    expect(body.rpcEndpoint).toBe("http://127.0.0.1:8767/a2a");
    expect(body.cardIntegrity.alg).toBe("sha256");
    expect(body.cardIntegrity.digest.length).toBe(64);
    expect(body.capabilities.signedAttestations).toBe(true);
    expect(body.skills.map((s) => s.id)).toEqual(["autonomous-pipeline", "spec-check", "model-roi"]);
  });

  it("computes live per-model ROI and routing recommendations at GET /api/roi", async () => {
    tempHome = mkdtempSync(join(tmpdir(), "sw-roi-dash-"));
    mkdirSync(join(tempHome, ".shipwright"), { recursive: true });
    const nowIso = new Date().toISOString();
    const lines = [
      JSON.stringify({ type: "pipeline.completed", ts: nowIso, model: "sonnet", result: "success", outcome: "merged", cost_usd: 1.5 }),
      JSON.stringify({ type: "pipeline.completed", ts: nowIso, model: "sonnet", result: "success", outcome: "merged", cost_usd: 1.5 }),
      JSON.stringify({ type: "pipeline.completed", ts: nowIso, model: "opus", result: "success", outcome: "merged", cost_usd: 8.0 }),
      JSON.stringify({ type: "pipeline.completed", ts: nowIso, model: "opus", result: "success", outcome: "merged", cost_usd: 8.0 }),
    ];
    // Ended well, but its pull request is still open.
    lines.push(JSON.stringify({ type: "pipeline.completed", ts: nowIso, model: "opus", result: "success", outcome: "pr_open" }));
    writeFileSync(join(tempHome, ".shipwright", "events.jsonl"), `${lines.join("\n")}\n`, "utf8");

    const url = new URL("http://127.0.0.1:8767/api/roi?days=30");
    const res = await handleFrontierRoute(new Request(url), url, { home: tempHome });
    expect(res?.status).toBe(200);
    const body = (await res?.json()) as {
      totalRuns: number;
      totalMerged: number;
      totalCostUsd: number;
      recommendations: string[];
    };
    expect(body.totalRuns).toBe(5);
    expect(body.totalMerged).toBe(4);
    expect(body.totalCostUsd).toBe(19);
    expect(body.recommendations.length).toBeGreaterThan(0);
  });

  it("executes A2A v1.0 JSON-RPC tasks/send, tasks/get, tasks/cancel at POST /a2a", async () => {
    const url = new URL("http://127.0.0.1:8767/a2a");
    const sendReq = new Request(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tasks/send",
        params: { id: "task-42", skill: "agent-card", message: { parts: [{ text: "discover" }] } },
      }),
    });
    const sendRes = await handleFrontierRoute(sendReq, url, { home: "/tmp/none", version: "4.1.0" });
    expect(sendRes?.status).toBe(200);
    const sent = (await sendRes?.json()) as { result: { id: string; state: string; artifacts: unknown[] } };
    expect(sent.result.id).toBe("task-42");
    expect(sent.result.state).toBe("completed");
    expect(sent.result.artifacts.length).toBe(1);

    const getRes = await handleFrontierRoute(
      new Request(url, {
        method: "POST",
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tasks/get", params: { id: "task-42" } }),
      }),
      url,
      { home: "/tmp/none" },
    );
    expect(getRes?.status).toBe(200);

    const cancelRes = await handleFrontierRoute(
      new Request(url, {
        method: "POST",
        body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tasks/cancel", params: { id: "task-42" } }),
      }),
      url,
      { home: "/tmp/none" },
    );
    // It has its answer already, so there is nothing to cancel.
    expect(cancelRes?.status).toBe(409);

    const unknownRes = await handleFrontierRoute(
      new Request(url, {
        method: "POST",
        body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tasks/nope", params: {} }),
      }),
      url,
      { home: "/tmp/none" },
    );
    expect(unknownRes?.status).toBe(400);
  });

  it("serves unified Frontier Control Plane summary at GET /api/frontier/summary", async () => {
    tempHome = mkdtempSync(join(tmpdir(), "sw-frontier-ctrl-"));
    mkdirSync(join(tempHome, ".shipwright"), { recursive: true });
    writeFileSync(
      join(tempHome, ".shipwright", "otel-spans.json"),
      JSON.stringify([
        { service: "api", operation: "POST /x", status: "error", statusCode: 500, errorMessage: "timeout" },
        { service: "api", operation: "GET /ok", status: "ok", statusCode: 200 },
      ]),
      "utf8",
    );
    const url = new URL("http://127.0.0.1:8767/api/frontier/summary");
    const res = await handleFrontierRoute(new Request(url), url, { home: tempHome, version: "4.1.0" });
    expect(res?.status).toBe(200);
    const body = (await res?.json()) as {
      trust: { algorithm: string; tiers: unknown[] };
      evolution: { paretoFrontier: string[]; variants: unknown[] };
      otel: { errorRatePct: number; action: string; compiledHoldouts: number };
      a2a: { protocolVersion: string; cardDigest: string };
    };
    expect(body.trust.algorithm).toBe("ed25519");
    expect(body.trust.tiers).toHaveLength(3);
    // No run was recorded, so no model is ranked and no sample numbers stand in for one.
    expect(body.evolution.variants).toEqual([]);
    expect(body.evolution.paretoFrontier).toEqual([]);
    expect(body.otel.errorRatePct).toBe(50);
    expect(body.otel.action).toBe("trip_breaker_and_rollback");
    expect(body.otel.compiledHoldouts).toBe(1);
    expect(body.a2a.protocolVersion).toBe("1.0.0");
    expect(body.a2a.cardDigest.length).toBe(64);
  });

  it("counts sealed receipts and pinned tools from the run history", async () => {
    const url = new URL("http://127.0.0.1:8767/api/frontier/summary");
    const events = [
      { type: "trust.attested" },
      { type: "redteam.supply_chain_verified", violations: 9 },
      { type: "redteam.supply_chain_pinned", count: 4 },
    ];
    const ask = async (more: object[]) => {
      const env = { home: "/tmp/none", readEvents: () => [...events, ...more] as never };
      return (await (await handleFrontierRoute(new Request(url), url, env))?.json()) as Record<string, unknown>;
    };
    const fresh = await ask([]);
    expect(fresh.trust).toMatchObject({ verifiedReceipts: 1 });
    // The check is older than the pins, so what it found no longer counts.
    expect(fresh.redteam).toEqual({ status: "clean", pinnedArtifacts: 4, driftCount: 0 });
    const drifted = await ask([{ type: "redteam.supply_chain_verified", violations: 2 }]);
    expect(drifted.redteam).toEqual({ status: "alert", pinnedArtifacts: 4, driftCount: 2 });
  });

  it("streams A2A v1.0 SSE task lifecycle events for tasks/sendSubscribe", async () => {
    const url = new URL("http://127.0.0.1:8767/a2a");
    const req = new Request(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "sse-1",
        method: "tasks/sendSubscribe",
        params: { id: "stream-99", skill: "agent-card", message: { parts: [{ text: "stream" }] } },
      }),
    });
    const res = await handleFrontierRoute(req, url, { home: "/tmp/none", version: "4.1.0" });
    expect(res?.status).toBe(200);
    expect(res?.headers.get("Content-Type")).toContain("text/event-stream");
    const text = await res?.text();
    expect(text).toContain("event: task.status");
    expect(text).toContain('"state":"completed"');
    expect(text).toContain("event: task.artifact");
    expect(text).toContain('"final":true');
  });
});
