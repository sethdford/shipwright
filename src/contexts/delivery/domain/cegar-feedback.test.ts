import { describe, expect, test } from "bun:test";
import { buildCegarRepairDirective } from "./cegar-feedback";

describe("buildCegarRepairDirective (CEGAR pure domain)", () => {
  test("returns empty string when all mechanical proof signals are clean", () => {
    expect(buildCegarRepairDirective({})).toBe("");
    expect(
      buildCegarRepairDirective({
        pccFailedGates: [],
        z3Counterexamples: [],
        specContradictions: [],
        satisficingFindings: [],
        shadowDrifts: [],
      }),
    ).toBe("");
  });

  test("formats PCC gate failures, Z3 counterexamples, spec unsat cores, SatisFix shortcuts, and Shadow Twin drifts", () => {
    const directive = buildCegarRepairDirective({
      pccFailedGates: [{ id: "G3_SATISFIX_100", detail: "1 satisficing shortcut found" }],
      z3Counterexamples: ["PCC-001: failedGates=1 yielded ALLOW_ZERO_HUMAN_MERGE"],
      specContradictions: ["REQ-001", "REQ-003"],
      satisficingFindings: [
        { rule: "skipped_test", line: 42, snippet: "test.skip('bypass', () => {})" },
      ],
      shadowDrifts: ["POST /refunds: status 500 != baseline 200"],
      autoSpecWitnesses: ["[W-PROBE-VACUOUS] retries >= 10 && retries <= 2 -> relax bounds"],
    });
    expect(directive).toContain("## CEGAR Repair Directives (Mechanical Proof Feedback)");
    expect(directive).toContain("### Failing PCC Gates");
    expect(directive).toContain("`G3_SATISFIX_100`: 1 satisficing shortcut found");
    expect(directive).toContain("### Z3 Counterexamples");
    expect(directive).toContain("PCC-001: failedGates=1");
    expect(directive).toContain("### Formal Spec Contradictions");
    expect(directive).toContain("`REQ-001`");
    expect(directive).toContain("`REQ-003`");
    expect(directive).toContain("### SatisFix Shortcut Violations");
    expect(directive).toContain("Line 42 (`skipped_test`)");
    expect(directive).toContain("### Shadow Twin Behavioral Drifts");
    expect(directive).toContain("POST /refunds: status 500 != baseline 200");
    expect(directive).toContain("### AutoSpec-Fix Counterexample Witnesses");
    expect(directive).toContain("[W-PROBE-VACUOUS]");
  });
});
