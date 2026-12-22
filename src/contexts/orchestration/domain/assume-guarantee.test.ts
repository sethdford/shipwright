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
});
