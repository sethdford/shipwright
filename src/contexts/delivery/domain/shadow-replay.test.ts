import { describe, expect, test } from "bun:test";
import {
  evaluateShadowReplay,
  extractJsonShape,
  mineRuntimeInvariants,
  type ShadowReplayPair,
  type ShadowTraceEntry,
} from "./shadow-replay";

describe("shadow-replay domain (v7.0 Pillar 4)", () => {
  test("mines runtime invariants (statuses, JSON keys, p99 latency, error rate) from traces", () => {
    const traces: ShadowTraceEntry[] = [
      {
        id: "t1",
        method: "get",
        path: "/api/orders",
        expectedStatus: 200,
        latencyMs: 25,
        responseBody: JSON.stringify({ ok: true, meta: { page: 1 } }),
      },
      {
        id: "t2",
        method: "GET",
        path: "/api/orders",
        expectedStatus: 200,
        latencyMs: 80,
        responseBody: JSON.stringify({ ok: true, meta: { page: 2 }, extra: "only-in-t2" }),
      },
    ];
    const inv = mineRuntimeInvariants(traces);
    expect(inv).toHaveLength(1);
    expect(inv[0]?.endpoint).toBe("GET /api/orders");
    expect(inv[0]?.allowedStatuses).toEqual([200]);
    expect(inv[0]?.jsonKeys).toEqual(["meta", "meta.page", "ok"]);
    expect(inv[0]?.p99LatencyMs).toBe(80);
    expect(inv[0]?.errorRatePct).toBe(0);
    expect(extractJsonShape('{"a":{"b":1}}')).toEqual(["a", "a.b"]);
  });

  test("passes at 100% equivalence when baseline and candidate responses match", () => {
    const pairs: ShadowReplayPair[] = [
      {
        trace: { id: "t1", method: "GET", path: "/health" },
        baseline: { status: 200, body: '{"status":"ok"}', latencyMs: 12 },
        candidate: { status: 200, body: '{"status":"ok"}', latencyMs: 15 },
      },
    ];
    const report = evaluateShadowReplay(pairs);
    expect(report.passed).toBe(true);
    expect(report.equivalencePct).toBe(100);
    expect(report.unexpectedDrifts).toBe(0);
  });

  test("flags unintended status, schema, and latency regressions while allowing declared paths", () => {
    const pairs: ShadowReplayPair[] = [
      {
        trace: { id: "t1", method: "GET", path: "/api/billing" },
        baseline: { status: 200, body: '{"total":100}', latencyMs: 20 },
        candidate: { status: 500, body: '{"error":"boom"}', latencyMs: 120 },
      },
      {
        trace: { id: "t2", method: "GET", path: "/api/v2/feature" },
        baseline: { status: 404, body: '{"error":"not_found"}', latencyMs: 10 },
        candidate: { status: 200, body: '{"enabled":true}', latencyMs: 12 },
      },
    ];
    const report = evaluateShadowReplay(pairs, { allowedPaths: ["/api/v2/feature"] });
    expect(report.passed).toBe(false);
    expect(report.unexpectedDrifts).toBe(3); // status + schema + latency on /api/billing
    expect(report.allowedDrifts).toBe(2); // status + schema on allowed /api/v2/feature
    expect(report.equivalencePct).toBe(50);
  });
});
