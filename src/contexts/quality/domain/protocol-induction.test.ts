import { describe, expect, test } from "bun:test";
import { DISTRIBUTED_SAGA_PROTOCOL, SHIPWRIGHT_FENCED_LEASE_PROTOCOL } from "./protocol-bmc";
import {
  compileKInductionQueries,
  DISTRIBUTED_SAGA_AUX_INVARIANT,
  emitLean4LeaseInductiveTheorem,
  SHIPWRIGHT_LEASE_AUX_INVARIANT,
} from "./protocol-induction";

describe("protocol-induction (v18.0 Pillar 1 — Unbounded k-Induction & Lean 4 Export)", () => {
  test("compiles base-case and inductive-step Z3 QF_LIA queries for Lease and Saga", () => {
    const lease = compileKInductionQueries(
      SHIPWRIGHT_FENCED_LEASE_PROTOCOL,
      SHIPWRIGHT_LEASE_AUX_INVARIANT,
      1,
    );
    expect(lease.k).toBe(1);
    expect(lease.baseSmt2).toContain("(assert (= lease_epoch_0 0))");
    expect(lease.stepSmt2).not.toContain("(assert (= lease_epoch_0 0))");
    expect(lease.stepSmt2).toContain("(assert (not (and");

    const saga = compileKInductionQueries(
      DISTRIBUTED_SAGA_PROTOCOL,
      DISTRIBUTED_SAGA_AUX_INVARIANT,
      1,
    );
    expect(saga.stepSmt2).toContain("(set-logic QF_LIA)");
  });

  test("emits zero-sorry Lean 4 unbounded safety theorem", () => {
    const leanSrc = emitLean4LeaseInductiveTheorem();
    expect(leanSrc).toContain("theorem unbounded_no_split_brain");
    expect(leanSrc).toContain("theorem stale_write_a_blocked");
    expect(leanSrc).toContain("theorem stale_write_b_blocked");
    expect(leanSrc).not.toContain("sorry");
    expect(leanSrc).not.toContain("axiom ");
  });

  test("hostile regressions: emits nonVacuitySmt2 and rejects SMT injection in auxInvariantSmt", () => {
    const valid = compileKInductionQueries(
      SHIPWRIGHT_FENCED_LEASE_PROTOCOL,
      SHIPWRIGHT_LEASE_AUX_INVARIANT,
      1,
    );
    expect(valid.valid).toBe(true);
    expect(valid.nonVacuitySmt2).toContain("(check-sat)");

    const injected = compileKInductionQueries(
      SHIPWRIGHT_FENCED_LEASE_PROTOCOL,
      "(and true) (assert false) (check-sat)",
      1,
    );
    expect(injected.valid).toBe(false);
    expect(injected.errors.some((e) => e.includes("forbidden SMT-LIB2"))).toBe(true);
  });
});
