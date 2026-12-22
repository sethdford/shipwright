import { describe, expect, test } from "bun:test";
import {
  AUTH_DOWNGRADE_TOPOLOGY,
  analyzeCompositionTopology,
  RETRY_STORM_TOPOLOGY,
  SAFE_PAYMENT_TOPOLOGY,
} from "./assume-guarantee";

describe("assume-guarantee (v18.0 Pillar 4 — Compositional Multi-Service Verifier)", () => {
  test("proves safe payment mesh DAG satisfies SLO, auth, capacity, and retry cap", () => {
    const res = analyzeCompositionTopology(SAFE_PAYMENT_TOPOLOGY);
    expect(res.acyclic).toBe(true);
    expect(res.edgeViolations).toEqual([]);
    expect(res.worstCaseLatencyMs).toBe(210);
    expect(res.maxRetryProduct).toBe(16);
    expect(res.sloSatisfied).toBe(true);
    expect(res.retryStormSafe).toBe(true);
    expect(res.smt2).toContain("(set-logic QF_LIA)");
  });

  test("catches 27x cascading retry storm and auth-level downgrade fail-closed", () => {
    const storm = analyzeCompositionTopology(RETRY_STORM_TOPOLOGY);
    expect(storm.maxRetryProduct).toBe(27);
    expect(storm.retryStormSafe).toBe(false);

    const auth = analyzeCompositionTopology(AUTH_DOWNGRADE_TOPOLOGY);
    expect(auth.edgeViolations.length).toBe(1);
    expect(auth.edgeViolations[0]).toContain("Auth downgrade");
  });

  test("a topology with no services does not satisfy its own contract", () => {
    const empty = analyzeCompositionTopology({ ...SAFE_PAYMENT_TOPOLOGY, services: [], edges: [] });
    expect(empty.edgeViolations.join()).toContain("at least one service");
    expect(empty.sloSatisfied).toBe(false);
  });

  test("hostile regressions: blocks negative latency, duplicate-name cycle bypass, diamond fan-in RPS overload, and SMT comment injection", () => {
    const firstSvc = SAFE_PAYMENT_TOPOLOGY.services[0];
    expect(firstSvc).toBeDefined();
    if (!firstSvc) return;

    // C3: Negative latency must be rejected fail-closed (never vacuous unsat)
    const negLat = analyzeCompositionTopology({
      ...SAFE_PAYMENT_TOPOLOGY,
      services: [
        {
          ...firstSvc,
          guarantees: { ...firstSvc.guarantees, maxLatencyMs: -50 },
        },
      ],
      edges: [],
    });
    expect(negLat.acyclic).toBe(false);
    expect(negLat.edgeViolations.length).toBeGreaterThan(0);

    // C7: Diamond fan-in RPS summing (B->D 800 + C->D 800 = 1600 > 1000)
    const diamond = analyzeCompositionTopology({
      name: "diamond\n(assert false)",
      endToEndSloMs: 200,
      maxRetryStormProduct: 8,
      services: [
        {
          name: "a",
          assumes: { maxInboundRps: 2000, minAuthLevel: 1 },
          guarantees: { maxLatencyMs: 10, retryMultiplier: 1, maxOutboundRps: 800, authLevel: 3 },
        },
        {
          name: "b",
          assumes: { maxInboundRps: 1000, minAuthLevel: 1 },
          guarantees: { maxLatencyMs: 10, retryMultiplier: 1, maxOutboundRps: 800, authLevel: 3 },
        },
        {
          name: "c",
          assumes: { maxInboundRps: 1000, minAuthLevel: 1 },
          guarantees: { maxLatencyMs: 10, retryMultiplier: 1, maxOutboundRps: 800, authLevel: 3 },
        },
        {
          name: "d",
          assumes: { maxInboundRps: 1000, minAuthLevel: 1 },
          guarantees: { maxLatencyMs: 10, retryMultiplier: 1, maxOutboundRps: 100, authLevel: 3 },
        },
      ],
      edges: [
        { from: "a", to: "b", callAmplification: 1 },
        { from: "a", to: "c", callAmplification: 1 },
        { from: "b", to: "d", callAmplification: 1 },
        { from: "c", to: "d", callAmplification: 1 },
      ],
    });
    expect(diamond.edgeViolations.some((v) => v.includes("Fan-in capacity breach"))).toBe(true);
    expect(diamond.smt2).not.toContain("\n(assert false)");

    // C6: Duplicate service names must fail schema validation (never bypass cycle check)
    const dup = analyzeCompositionTopology({
      ...SAFE_PAYMENT_TOPOLOGY,
      services: [firstSvc, firstSvc],
      edges: [{ from: "api_gateway", to: "api_gateway", callAmplification: 1 }],
    });
    expect(dup.acyclic).toBe(false);
    expect(dup.edgeViolations.some((v) => v.includes("Duplicate service"))).toBe(true);
  });
});
