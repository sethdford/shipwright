import { describe, expect, test } from "bun:test";
import {
  auditLeanExportStream,
  type CnfClause,
  type LratStep,
  parseDualKernelSelfTestOutput,
  verifyLratCertificate,
} from "./dual-kernel-lrat";

const UNSAT_2VAR: readonly CnfClause[] = [
  { id: 1, literals: [1, 2] },
  { id: 2, literals: [1, -2] },
  { id: 3, literals: [-1, 2] },
  { id: 4, literals: [-1, -2] },
];

describe("dual-kernel-lrat (v13.0 Pillar 3)", () => {
  test("verifies a valid checkable LRAT UNSAT proof certificate to empty clause", () => {
    const steps: readonly LratStep[] = [
      { id: 5, kind: "add", literals: [1], hints: [1, 2] },
      { id: 6, kind: "add", literals: [-1], hints: [3, 4] },
      { id: 7, kind: "add", literals: [], hints: [5, 6] },
    ];
    const res = verifyLratCertificate(UNSAT_2VAR, steps);
    expect(res.verified).toBe(true);
    expect(res.derivedEmptyClause).toBe(true);
    expect(res.stepsChecked).toBe(3);
  });

  test("rejects forged LRAT hints, deleted clause references, and incomplete proofs", () => {
    const forged = verifyLratCertificate(UNSAT_2VAR, [
      { id: 5, kind: "add", literals: [], hints: [1, 3] },
    ]);
    expect(forged.verified).toBe(false);
    expect(forged.reason).toContain("not unit");

    const deletedRef = verifyLratCertificate(UNSAT_2VAR, [
      { id: 5, kind: "delete", hints: [2] },
      { id: 6, kind: "add", literals: [1], hints: [1, 2] },
    ]);
    expect(deletedRef.verified).toBe(false);
    expect(deletedRef.reason).toContain("does not exist or was deleted");

    const noEmpty = verifyLratCertificate(UNSAT_2VAR, [
      { id: 5, kind: "add", literals: [1], hints: [1, 2] },
    ]);
    expect(noEmpty.verified).toBe(false);
    expect(noEmpty.derivedEmptyClause).toBe(false);
  });

  test("audits lean4export v3.0 streams and blocks #OPAQ, sorryAx, trustCompiler, and custom axioms", () => {
    const clean = auditLeanExportStream(
      ["#AX 1 propext", "#AX 2 Classical.choice", "#AX 3 Quot.sound", "#THM 4 Core.main"].join(
        "\n",
      ),
    );
    expect(clean.passed).toBe(true);
    expect(clean.theoremCount).toBe(1);

    const poisoned = auditLeanExportStream(
      [
        "#AX 1 sorryAx",
        "#AX 2 Lean.trustCompiler",
        "#AX 3 Evil.customAxiom",
        "#OPAQ 4 HiddenDef",
      ].join("\n"),
    );
    expect(poisoned.passed).toBe(false);
    expect(poisoned.opaqueMarkers).toBe(1);
    expect(poisoned.forbiddenAxioms).toEqual(["sorryAx", "Lean.trustCompiler"]);
    expect(poisoned.nonStandardAxioms).toEqual(["Evil.customAxiom"]);
  });

  test("parses and enforces zero FP/FN on dual-kernel-rs --self-test output", () => {
    const ok = parseDualKernelSelfTestOutput(
      '{"verifier":"dual-kernel-rs","zero_external_crates":true,"sha256_kat":"PASS","total":27,"tp":19,"tn":8,"fp":0,"fn":0,"PASS":true}',
    );
    expect(ok?.passed).toBe(true);

    const fpFail = parseDualKernelSelfTestOutput(
      '{"verifier":"dual-kernel-rs","zero_external_crates":true,"sha256_kat":"PASS","total":27,"tp":19,"tn":7,"fp":1,"fn":0,"PASS":true}',
    );
    expect(fpFail?.passed).toBe(false);
  });
});
