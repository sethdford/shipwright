import { describe, expect, test } from "bun:test";
import {
  auditColumnIfcFlow,
  checkSchemaEvolution,
  compileDataInvariantSmt,
  parseZ3DataVerdict,
} from "./data-pipeline-verifier";

describe("data-pipeline-verifier (v16.0 Pack 2 — Verified Data Pipelines)", () => {
  test("accepts widening schema evolution and rejects column drops or type narrowing", () => {
    const ok = checkSchemaEvolution(
      [{ name: "id", type: "int", nullable: false, classification: "INTERNAL" }],
      [{ name: "id", type: "bigint", nullable: false, classification: "INTERNAL" }],
    );
    expect(ok.compatible).toBe(true);

    const bad = checkSchemaEvolution(
      [
        { name: "id", type: "bigint", nullable: false, classification: "INTERNAL" },
        { name: "email", type: "text", nullable: false, classification: "PII" },
      ],
      [{ name: "id", type: "int", nullable: true, classification: "INTERNAL" }],
    );
    expect(bad.compatible).toBe(false);
    expect(bad.violations.length).toBe(3);
  });

  test("catches unredacted PII/PCI flow to PUBLIC and approves SHA-256 declassifier", () => {
    const leak = auditColumnIfcFlow([
      {
        sourceTable: "users",
        sourceColumn: "ssn",
        sourceClass: "PCI",
        sinkTable: "llm_training_export",
        sinkMaxClass: "PUBLIC",
        declassifier: "none",
      },
    ]);
    expect(leak.passed).toBe(false);
    expect(leak.smt2).toContain("(assert (= eff_0 3))");

    const safe = auditColumnIfcFlow([
      {
        sourceTable: "users",
        sourceColumn: "ssn",
        sourceClass: "PCI",
        sinkTable: "llm_training_export",
        sinkMaxClass: "PUBLIC",
        declassifier: "hash_sha256",
      },
    ]);
    expect(safe.passed).toBe(true);
    expect(safe.smt2).toContain("(assert (= eff_0 0))");
  });

  test("compiles financial conservation and Shadow-Twin row drift invariants to Z3 QF_LIA", () => {
    const smt = compileDataInvariantSmt({
      baselineRows: 1000,
      candidateRows: 1005,
      revenueCents: 50000,
      creditsCents: 50000,
      debitsCents: 50000,
      nullCount: 2,
      maxNullRateBps: 50,
      maxRowDriftBps: 100,
    });
    expect(smt).toContain("(not (= credits debits))");
    expect(parseZ3DataVerdict(0, "unsat\n", "").proved).toBe(true);
    expect(parseZ3DataVerdict(0, "sat\n", "").verdict).toBe("COUNTEREXAMPLE_SAT");
  });
});
