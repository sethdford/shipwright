import { describe, expect, test } from "bun:test";
import {
  compileIfcNonInterferenceSmt2,
  DEFAULT_PURPOSE_POLICY,
  endorseDatum,
  evaluateIfcFlow,
  meetIntegrity,
} from "./purpose-ifc";

describe("Purpose-Compiled Information-Flow Non-Interference (arXiv:2610.16414)", () => {
  test("blocks untrusted or derived data flowing into privileged git_push sink", () => {
    const decision = evaluateIfcFlow(
      DEFAULT_PURPOSE_POLICY,
      [
        { id: "cfg", source: "repo-policy", label: "trusted" },
        { id: "issue", source: "github-issue", label: "untrusted" },
      ],
      "git_push",
    );
    expect(decision.allowed).toBe(false);
    expect(decision.ruleId).toBe("IFC-ENDORSEMENT-REQUIRED");
    expect(decision.effectiveLabel).toBe("untrusted");
  });

  test("permits git_push only after deterministic verifier endorsement", () => {
    const endorsed = endorseDatum(
      { id: "patch", source: "agent-diff", label: "derived" },
      "z3-pcc-receipt-891",
    );
    expect(endorsed.label).toBe("verifier_endorsed");
    const decision = evaluateIfcFlow(DEFAULT_PURPOSE_POLICY, [endorsed], "git_push");
    expect(decision.allowed).toBe(true);
    expect(decision.ruleId).toBe("IFC-ALLOW");
  });

  test("denies sinks outside compiled purpose graph (workflow_edit, secret_read)", () => {
    const decision = evaluateIfcFlow(
      DEFAULT_PURPOSE_POLICY,
      [{ id: "op", source: "operator", label: "trusted" }],
      "workflow_edit",
    );
    expect(decision.allowed).toBe(false);
    expect(decision.ruleId).toBe("IFC-PURPOSE-DENIED");
  });

  test("lattice meet conservatively propagates lowest integrity", () => {
    expect(meetIntegrity(["trusted", "verifier_endorsed", "derived"])).toBe("derived");
    expect(meetIntegrity(["trusted", "untrusted"])).toBe("untrusted");
    expect(meetIntegrity([])).toBe("trusted");
  });

  test("emits valid QF_LIA non-interference theorem", () => {
    const smt = compileIfcNonInterferenceSmt2(DEFAULT_PURPOSE_POLICY);
    expect(smt).toContain("(set-logic QF_LIA)");
    expect(smt).toContain("(check-sat)");
  });

  test("RED-TEAM C3: unknown/non-canonical labels and unknown sinks fail closed to untrusted/DENY", () => {
    const badLabel = "UNTRUSTED" as unknown as "untrusted";
    expect(meetIntegrity(["trusted", badLabel])).toBe("untrusted");
    const decision = evaluateIfcFlow(
      DEFAULT_PURPOSE_POLICY,
      [{ id: "x", source: "cli", label: badLabel }],
      "git_push",
    );
    expect(decision.allowed).toBe(false);
    expect(decision.effectiveLabel).toBe("untrusted");
    const badSink = evaluateIfcFlow(
      DEFAULT_PURPOSE_POLICY,
      [{ id: "op", source: "cli", label: "trusted" }],
      "unknown_sink" as unknown as "git_push",
    );
    expect(badSink.allowed).toBe(false);
    expect(badSink.ruleId).toBe("IFC-PURPOSE-DENIED");
  });
});
