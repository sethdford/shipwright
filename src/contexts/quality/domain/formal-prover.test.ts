import { describe, expect, test } from "bun:test";
import {
  compileBuiltinObligations,
  extractObligationsFromText,
  parseZ3Output,
  summarizeCertificate,
} from "./formal-prover";

describe("neuro-symbolic SMT-LIB2 formal prover (Wave E1)", () => {
  test("compiles built-in fencing, budget, breaker-monotonicity, f10, trust-tier, and PCC-001 safety obligations", () => {
    const all = compileBuiltinObligations("all");
    expect(all.length).toBe(6);
    expect(all.map((o) => o.id)).toEqual([
      "FENCE-001",
      "BUDGET-001",
      "TRUST-001",
      "BREAKER-001",
      "F10-001",
      "PCC-001",
    ]);
    for (const ob of all) {
      expect(ob.smtLib2).toContain("(check-sat)");
    }
  });

  test("extracts @smt-invariant annotations and discount spec obligations", () => {
    const annotated = extractObligationsFromText(
      "// @smt-invariant non-neg: vars=[x, y] assume=[(>= x 0); (>= y 0)] prove=(>= (+ x y) 0)",
    );
    expect(annotated.length).toBe(1);
    expect(annotated[0]?.name).toBe("non-neg");
    expect(annotated[0]?.smtLib2).toContain("(assert (not (>= (+ x y) 0)))");

    const spec = extractObligationsFromText("Must validate subtotalCents and percentOff bounds");
    expect(spec.length).toBe(1);
    expect(spec[0]?.name).toBe("discount-bounds-non-negative");
  });

  test("parses Z3 unsat proofs and sat counterexample models cleanly", () => {
    expect(parseZ3Output("unsat\n")).toEqual({ status: "proved" });
    const sat = parseZ3Output(
      "sat\n(\n  (define-fun x () Int (- 1))\n  (define-fun y () Int 5)\n)\n",
    );
    expect(sat.status).toBe("counterexample");
    expect(sat.counterexample).toEqual({ x: "(- 1)", y: "5" });

    const cert = summarizeCertificate("z3", "Z3 4.8.12", [
      { id: "1", name: "a", category: "fencing", status: "proved", solverOutput: "unsat" },
      {
        id: "2",
        name: "b",
        category: "spec",
        status: "counterexample",
        counterexample: { x: "(- 1)" },
        solverOutput: "sat",
      },
    ]);
    expect(cert.verdict).toBe("counterexample");
    expect(cert.proved).toBe(1);
    expect(cert.counterexamples).toBe(1);
  });
});
