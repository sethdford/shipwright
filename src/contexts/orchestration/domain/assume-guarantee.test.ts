import { describe, expect, test } from "bun:test";
import { analyzeCompositionTopology } from "./assume-guarantee";
import {
  AUTH_DOWNGRADE_TOPOLOGY,
  RETRY_STORM_TOPOLOGY,
  SAFE_PAYMENT_TOPOLOGY,
} from "./sample-topologies";

describe("assume-guarantee (v18.0 Pillar 4 — Compositional Multi-Service Verifier)", () => {
  test("proves safe payment mesh DAG satisfies SLO, auth, capacity, and retry cap", () => {
    const res = analyzeCompositionTopology(SAFE_PAYMENT_TOPOLOGY);
    expect(res.acyclic).toBe(true);
    expect(res.edgeViolations).toEqual([]);
    expect(res.worstCaseLatencyMs).toBe(210);
    expect(res.maxRetryProduct).toBe(8);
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

  test("an empty topology, or one with a missing number, does not satisfy the contract", () => {
    const empty = { ...SAFE_PAYMENT_TOPOLOGY, services: [], edges: [] };
    expect(analyzeCompositionTopology(empty).edgeViolations).toContain("Topology has no services.");
    const [first, ...rest] = SAFE_PAYMENT_TOPOLOGY.services;
    if (!first) throw new Error("fixture has no services");
    const { authLevel: _, ...guarantees } = first.guarantees;
    const broken = { ...first, guarantees: guarantees as typeof first.guarantees };
    const res = analyzeCompositionTopology({
      ...SAFE_PAYMENT_TOPOLOGY,
      services: [broken, ...rest],
    });
    expect(res.edgeViolations.join()).toContain("is missing a number");
  });
});
