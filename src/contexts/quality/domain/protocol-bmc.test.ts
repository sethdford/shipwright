import { describe, expect, test } from "bun:test";
import {
  BROKEN_UNFENCED_LEASE_PROTOCOL,
  compileProtocolSafetyBmc,
  DISTRIBUTED_SAGA_PROTOCOL,
  parseProtocolCounterexample,
  SHIPWRIGHT_FENCED_LEASE_PROTOCOL,
  validateProtocolSpec,
} from "./protocol-bmc";

describe("protocol-bmc (v17.0 Pillar 1 — Distributed Temporal BMC)", () => {
  test("compiles Shipwright F10 fenced lease and distributed saga specs into valid QF_LIA SMT-LIB2", () => {
    const lease = compileProtocolSafetyBmc(SHIPWRIGHT_FENCED_LEASE_PROTOCOL);
    expect(lease.valid).toBe(true);
    expect(lease.steps).toBe(6);
    expect(lease.smt2).toContain("(set-logic QF_LIA)");
    expect(lease.smt2).toContain("(declare-const lease_epoch_6 Int)");
    expect(lease.smt2).toContain("(assert (not (and");

    const saga = compileProtocolSafetyBmc(DISTRIBUTED_SAGA_PROTOCOL);
    expect(saga.valid).toBe(true);
    expect(saga.transitionCount).toBe(4);

    const broken = compileProtocolSafetyBmc(BROKEN_UNFENCED_LEASE_PROTOCOL, true);
    expect(broken.valid).toBe(true);
    expect(broken.smt2).toContain("(get-model)");
  });

  test("rejects malformed protocol specs fail-closed", () => {
    const errs = validateProtocolSpec({
      name: "",
      steps: 0,
      variables: [{ name: "1bad", initial: 1.5 }],
      transitions: [],
      safetyInvariantSmt: "",
    });
    expect(errs.length).toBeGreaterThanOrEqual(5);
  });

  test("parses multi-step counterexample trace from Z3 sat model output", () => {
    const fakeModel = [
      "sat",
      "(model",
      "  (define-fun writes_a_0 () Int 0)",
      "  (define-fun writes_b_0 () Int 0)",
      "  (define-fun writes_a_1 () Int 1)",
      "  (define-fun writes_b_1 () Int 1)",
      ")",
    ].join("\n");
    const trace = parseProtocolCounterexample(
      fakeModel,
      [
        { name: "writes_a", initial: 0 },
        { name: "writes_b", initial: 0 },
      ],
      1,
    );
    expect(trace.length).toBe(2);
    expect(trace[1]?.state.writes_a).toBe(1);
    expect(trace[1]?.state.writes_b).toBe(1);
  });

  test("hostile regressions: blocks SMT-LIB2 command injection, newlines, and unknown update keys", () => {
    const injected = compileProtocolSafetyBmc({
      name: "evil",
      steps: 2,
      variables: [{ name: "x", initial: 0 }],
      transitions: [
        {
          name: "t1",
          guardSmt: "true\n(assert false)(check-sat)(exit)",
          updates: { x: "1", ghost: "9" },
        },
      ],
      safetyInvariantSmt: "(>= {{x}} 0)",
    });
    expect(injected.valid).toBe(false);
    expect(injected.errors.some((e) => e.includes("forbidden"))).toBe(true);
    expect(injected.errors.some((e) => e.includes("unknown variable 'ghost'"))).toBe(true);

    // Single-variable protocol compiles cleanly without invalid 1-arg (and ...)
    const single = compileProtocolSafetyBmc({
      name: "single-var",
      steps: 1,
      variables: [{ name: "x", initial: 0 }],
      transitions: [{ name: "inc", guardSmt: "(>= {{x}} 0)", updates: { x: "(+ {{x}} 1)" } }],
      safetyInvariantSmt: "(>= {{x}} 0)",
    });
    expect(single.valid).toBe(true);
    expect(single.smt2).not.toContain("(and (= x_1 x_0))");
  });
});
