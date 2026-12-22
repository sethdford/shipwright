import { describe, expect, it } from "bun:test";
import { compileFormalSpec, detectStaticContradictions, parseZ3SpecOutput } from "./spec-compiler";

describe("compileFormalSpec (v7.0 Pillar 1)", () => {
  it("does not take the condition of a requirement for something that always holds", () => {
    const spec = compileFormalSpec(
      [
        "- The API must return 200 when quantity is at most 10.",
        "- The API must reject an order if quantity is greater than 10, always.",
        "- latency must be less than 100 when load is above 5",
      ].join("\n"),
    );
    expect(spec.requirements.map((r) => r.conditional ?? false)).toEqual([true, true, false]);
    expect(spec.requirements[2]?.constraint).toEqual({ variable: "latency", op: "<", value: 100 });
    expect(spec.smt2).toContain("(assert (! (< latency 100) :named REQ-003))");
    expect(spec.smt2).not.toMatch(/named REQ-00[12]/);
    expect(spec.missingBoundaryQuestions.join()).not.toContain("quantity");
  });

  it("compiles requirements into atomic REQ-NNN atoms, SMT-LIB2, and boundary questions", () => {
    const md = [
      "# Rate Limiter Spec",
      "- requests_per_min must be at most 100",
      "- All endpoints must enforce HMAC authentication tokens",
    ].join("\n");
    const compiled = compileFormalSpec(md, "rate-limit.md");
    expect(compiled.requirements).toHaveLength(2);
    expect(compiled.requirements[0]?.id).toBe("REQ-001");
    expect(compiled.requirements[0]?.constraint).toEqual({
      variable: "requests_per_min",
      op: "<=",
      value: 100,
    });
    expect(compiled.requirements[1]?.category).toBe("security_invariant");
    expect(compiled.smt2).toContain("(declare-const requests_per_min Int)");
    expect(compiled.smt2).toContain(":named REQ-001");
    expect(compiled.missingBoundaryQuestions.some((q) => q.includes("lower bound"))).toBe(true);
  });

  it("detects mathematical contradictions both statically and from Z3 unsat-core output", () => {
    const contradictory = [
      "- timeout_ms must be at least 5000",
      "- timeout_ms must be at most 1000",
    ].join("\n");
    const compiled = compileFormalSpec(contradictory);
    expect(detectStaticContradictions(compiled.requirements)).toEqual(["REQ-001", "REQ-002"]);
    expect(parseZ3SpecOutput("unsat\n(REQ-001 REQ-002)\n")).toEqual({
      satisfiable: false,
      contradictingReqIds: ["REQ-001", "REQ-002"],
    });
  });

  it("compiles 3-var and 2-var relational arithmetic constraints into QF_LIA SMT-LIB2", () => {
    const md = [
      "- refund_amount <= order_total - prior_refunds",
      "- retry_count must not exceed max_retries",
      "- timeout_ms < deadline_ms",
    ].join("\n");
    const compiled = compileFormalSpec(md, "refunds.md");
    expect(compiled.requirements[0]?.symbolic).toEqual({
      smtExpr: "(<= refund_amount (- order_total prior_refunds))",
      variables: ["refund_amount", "order_total", "prior_refunds"],
      kind: "relational",
    });
    expect(compiled.requirements[1]?.symbolic).toEqual({
      smtExpr: "(<= retry_count max_retries)",
      variables: ["retry_count", "max_retries"],
      kind: "relational",
    });
    expect(compiled.requirements[2]?.symbolic).toEqual({
      smtExpr: "(< timeout_ms deadline_ms)",
      variables: ["timeout_ms", "deadline_ms"],
      kind: "relational",
    });
    expect(compiled.smt2).toContain("(declare-const order_total Int)");
    expect(compiled.smt2).toContain("(declare-const prior_refunds Int)");
    expect(compiled.smt2).toContain(
      "(assert (! (<= refund_amount (- order_total prior_refunds)) :named REQ-001))",
    );
  });

  it("compiles FSM state-transition rules and detects opposing allowed/forbidden transitions", () => {
    const md = [
      "- Order cannot transition from cancelled to shipped",
      "- Must allow transition from cancelled to shipped",
    ].join("\n");
    const compiled = compileFormalSpec(md, "fsm.md");
    expect(compiled.requirements[0]?.category).toBe("state_transition");
    expect(compiled.requirements[0]?.symbolic).toEqual({
      smtExpr: "(= tr_cancelled_to_shipped 0)",
      variables: ["tr_cancelled_to_shipped"],
      kind: "state_transition",
    });
    expect(compiled.requirements[1]?.symbolic).toEqual({
      smtExpr: "(= tr_cancelled_to_shipped 1)",
      variables: ["tr_cancelled_to_shipped"],
      kind: "state_transition",
    });
    expect(detectStaticContradictions(compiled.requirements)).toEqual(["REQ-001", "REQ-002"]);
  });
});
