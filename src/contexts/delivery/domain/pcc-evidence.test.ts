import { describe, expect, test } from "bun:test";
import { assessPccEvidence, describePccEvidence } from "./pcc-evidence";

const score = { passedCount: 1, totalGates: 8, allow: false };

describe("PCC evidence", () => {
  test("a run without reports is described as not proven, and is not a contradiction", () => {
    const e = assessPccEvidence({}, undefined);
    expect(e.missing).toHaveLength(7);
    expect(e.contradicted).toEqual([]);
    expect(describePccEvidence(e, score)).toContain(
      "not proven; the merge rule decides whether a person must review it",
    );
  });

  test("a report that contradicts the change is a rejection", () => {
    const e = assessPccEvidence(
      { specReport: { satisfiable: false }, patchGuardAudit: { exploitsFound: 2 } },
      { counterexamples: 0, verdict: "counterexample" },
    );
    expect(e.contradicted).toEqual([
      "the spec contradicts itself",
      "the formal proof has 1 counterexample(s)",
      "2 known vulnerability pattern(s) found",
    ]);
    expect(describePccEvidence(e, score)).toContain("Rejected:");
  });
});
