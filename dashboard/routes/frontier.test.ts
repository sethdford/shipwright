import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { handleFrontierRoute } from "./frontier.js";

let tempHome: string | undefined;

afterEach(() => {
  if (tempHome) rmSync(tempHome, { recursive: true, force: true });
  tempHome = undefined;
});

describe("dashboard frontier routes (A2A Agent Card + /api/roi)", () => {
  it("serves Linux Foundation A2A 0.2.0 Agent Card at /.well-known/agent.json", async () => {
    const url = new URL("http://127.0.0.1:8767/.well-known/agent.json");
    const res = handleFrontierRoute(new Request(url), url, { home: "/tmp/none", version: "4.1.0" });
    expect(res).not.toBeNull();
    expect(res?.status).toBe(200);
    const body = (await res?.json()) as {
      protocolVersion: string;
      url: string;
      capabilities: { fencedSideEffects: boolean; sandboxedExecution: boolean };
      skills: Array<{ id: string }>;
    };
    expect(body.protocolVersion).toBe("0.2.0");
    expect(body.url).toBe("http://127.0.0.1:8767");
    expect(body.capabilities.fencedSideEffects).toBe(true);
    expect(body.skills.some((s) => s.id === "mutate")).toBe(true);
    expect(body.skills.some((s) => s.id === "spec-check")).toBe(true);
  });

  it("computes live per-model ROI and routing recommendations at GET /api/roi", async () => {
    tempHome = mkdtempSync(join(tmpdir(), "sw-roi-dash-"));
    mkdirSync(join(tempHome, ".shipwright"), { recursive: true });
    const nowIso = new Date().toISOString();
    const lines = [
      JSON.stringify({ type: "pipeline.completed", ts: nowIso, model: "sonnet", result: "success", cost_usd: 1.5 }),
      JSON.stringify({ type: "pipeline.completed", ts: nowIso, model: "sonnet", result: "success", cost_usd: 1.5 }),
      JSON.stringify({ type: "pipeline.completed", ts: nowIso, model: "opus", result: "success", cost_usd: 8.0 }),
      JSON.stringify({ type: "pipeline.completed", ts: nowIso, model: "opus", result: "success", cost_usd: 8.0 }),
    ];
    writeFileSync(join(tempHome, ".shipwright", "events.jsonl"), `${lines.join("\n")}\n`, "utf8");

    const url = new URL("http://127.0.0.1:8767/api/roi?days=30");
    const res = handleFrontierRoute(new Request(url), url, { home: tempHome });
    expect(res?.status).toBe(200);
    const body = (await res?.json()) as {
      totalRuns: number;
      totalMerged: number;
      totalCostUsd: number;
      recommendations: string[];
    };
    expect(body.totalRuns).toBe(4);
    expect(body.totalMerged).toBe(4);
    expect(body.totalCostUsd).toBe(19);
    expect(body.recommendations.length).toBeGreaterThan(0);
  });
});
