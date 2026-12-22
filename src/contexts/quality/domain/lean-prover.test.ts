import { describe, expect, test } from "bun:test";
import { auditLeanAxiomOutput, parseLeanPrintAxiomsOutput } from "./lean-prover";

describe("lean-prover (v14.0 Pillar 2)", () => {
  test("parses multi-line wrapped Lean 4 #print axioms output and constructive theorems", () => {
    const stdout = [
      "'ShipwrightKernel.IfcLattice.flowsTo_refl' does not depend on any axioms",
      "'ShipwrightKernel.FenceToken.old_holder_rejected_after_takeover' depends on axioms: [propext,",
      " Classical.choice,",
      " Quot.sound]",
    ].join("\n");
    const parsed = parseLeanPrintAxiomsOutput(stdout);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]?.axioms).toEqual([]);
    expect(parsed[1]?.axioms).toEqual(["propext", "Classical.choice", "Quot.sound"]);

    const audit = auditLeanAxiomOutput(stdout, 0);
    expect(audit.passed).toBe(true);
    expect(audit.theoremsAudited).toBe(2);
    expect(audit.constructiveTheorems).toBe(1);
    expect(audit.violations).toEqual([]);
  });

  test("rejects sorryAx, Lean.ofReduceBool, Lean.trustCompiler, custom axioms, and zero-theorem output", () => {
    const sorryOut = "'Bad.thm' depends on axioms: [propext, sorryAx]";
    const r1 = auditLeanAxiomOutput(sorryOut, 0);
    expect(r1.passed).toBe(false);
    expect(r1.forbiddenAxioms).toContain("sorryAx");

    const nativeDecideOut =
      "'Bad.native' depends on axioms: [Lean.ofReduceBool, Lean.trustCompiler]";
    const r2 = auditLeanAxiomOutput(nativeDecideOut, 0);
    expect(r2.passed).toBe(false);
    expect(r2.forbiddenAxioms).toContain("Lean.ofReduceBool");
    expect(r2.forbiddenAxioms).toContain("Lean.trustCompiler");

    const customOut = "'Bad.custom' depends on axioms: [MyFakeAxiom]";
    const r3 = auditLeanAxiomOutput(customOut, 0);
    expect(r3.passed).toBe(false);
    expect(r3.nonStandardAxioms).toContain("MyFakeAxiom");

    const emptyOut = auditLeanAxiomOutput("", 0);
    expect(emptyOut.passed).toBe(false);

    const failExit = auditLeanAxiomOutput(
      "'Good.t' does not depend on any axioms",
      1,
      "type mismatch",
    );
    expect(failExit.passed).toBe(false);
  });
});
