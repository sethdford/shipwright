import { describe, expect, test } from "bun:test";
import {
  ALL_BITVEC_PRESETS,
  buildBitVecObligation,
  parseZ3BitVecOutput,
  synthesizeBitBlastLratProof,
} from "./bitvec-prover";

describe("bitvec-prover (v14.0 Pillar 3)", () => {
  test("emits QF_BV SMT-LIB2 for all 5 machine-word presets in guarded and unguarded modes", () => {
    for (const id of ALL_BITVEC_PRESETS) {
      const g = buildBitVecObligation(id, true);
      const u = buildBitVecObligation(id, false);
      expect(g.smt2).toContain("(set-logic QF_BV)");
      expect(u.smt2).toContain("(set-logic QF_BV)");
      expect(g.smt2).not.toBe(u.smt2);
    }
  });

  test("synthesizes a bit-blasted shift32 mask LRAT UNSAT proof across all 27 upper bits independently verified by verifyLratCertificate", () => {
    const bundle = synthesizeBitBlastLratProof();
    expect(bundle.verified).toBe(true);
    expect(bundle.stepsChecked).toBe(28);
    expect(bundle.clauses.length).toBe(56);
  });

  test("parseZ3BitVecOutput distinguishes PROVED_UNSAT, COUNTEREXAMPLE_SAT, and fails closed on errors", () => {
    expect(parseZ3BitVecOutput("u32-add", true, "unsat\n", "", 0).status).toBe("PROVED_UNSAT");
    expect(parseZ3BitVecOutput("u32-add", false, "sat\n(model ...)", "", 0).status).toBe(
      "COUNTEREXAMPLE_SAT",
    );
    expect(parseZ3BitVecOutput("u32-add", true, "", '(error "parse error")', 1).status).toBe(
      "ERROR",
    );
    expect(parseZ3BitVecOutput("u32-add", true, "unknown\n", "", 0).status).toBe("ERROR");
  });
});
