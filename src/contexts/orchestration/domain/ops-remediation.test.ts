import { describe, expect, test } from "bun:test";
import {
  compileOpsBlastRadiusSmt,
  DEFAULT_OPS_POLICY,
  parseZ3OpsVerdict,
  planRemediationFromAlert,
  validateOpsEnvelope,
} from "./ops-remediation";

describe("ops-remediation (v16.0 Pack 1 — Autonomous Operations & AIOps)", () => {
  test("plans bounded scale-up with inverse rollback and valid Z3 SMT-LIB2 obligation", () => {
    const plan = planRemediationFromAlert({
      service: "checkout-api",
      namespace: "production",
      metric: "p99_latency_ms",
      observed: 1200,
      threshold: 400,
      currentReplicas: 4,
    });
    expect(plan.allowed).toBe(true);
    expect(plan.action.kind).toBe("scale_deployment");
    expect(plan.action.targetReplicas).toBe(6);
    expect(plan.rollback.targetReplicas).toBe(4);
    expect(plan.smt2).toContain("(set-logic QF_LIA)");
    expect(plan.smt2).toContain("(assert (= replicas 6))");
  });

  test("rejects forbidden targets, disallowed namespaces, quorum breaches, and excess traffic shifts", () => {
    const errs = validateOpsEnvelope(
      {
        kind: "shift_traffic",
        cluster: "prod-1",
        namespace: "kube-system",
        target: "etcd",
        targetReplicas: 1,
        trafficShiftPct: 60,
        estimatedCostDeltaUsd: 500,
        reason: "unsafe",
      },
      DEFAULT_OPS_POLICY,
    );
    expect(errs.length).toBeGreaterThanOrEqual(5);
    expect(
      compileOpsBlastRadiusSmt({
        kind: "shift_traffic",
        cluster: "prod-1",
        namespace: "production",
        target: "api",
        targetReplicas: 1,
        trafficShiftPct: 60,
        estimatedCostDeltaUsd: 500,
        reason: "unsafe",
      }),
    ).toContain("(assert (= shift_pct 60))");
  });

  test("parses Z3 unsat, sat, and error outputs fail-closed", () => {
    expect(parseZ3OpsVerdict(0, "unsat\n", "").proved).toBe(true);
    expect(parseZ3OpsVerdict(0, "sat\n", "").verdict).toBe("COUNTEREXAMPLE_SAT");
    expect(parseZ3OpsVerdict(1, "", "boom").verdict).toBe("ERROR");
  });
});
