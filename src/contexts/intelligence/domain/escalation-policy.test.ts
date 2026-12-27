import { describe, expect, test } from "bun:test";
import { assessAutonomyDecision } from "./escalation-policy";

describe("Risk-Calibrated Dim-Factory Escalation Policy", () => {
  test("auto-merges low-blast-radius changes with strong proofs and zero ambiguity", () => {
    const d = assessAutonomyDecision({
      title: "Fix typo in formatter",
      filesChanged: 2,
      linesChanged: 18,
      touchesProtectedSurface: false,
      openAmbiguities: [],
      formalProofPassed: true,
      twinReplayPassed: true,
      refineActClean: true,
      signedReceipt: true,
    });
    expect(d.tier).toBe("auto_merge");
    expect(d.proofStrengthScore).toBe(100);
  });

  test("hard-blocks when RefineAct fails or protected surface lacks formal proof", () => {
    const unsafe = assessAutonomyDecision({
      title: "Modify CI workflow",
      filesChanged: 1,
      linesChanged: 10,
      touchesProtectedSurface: true,
      openAmbiguities: [],
      formalProofPassed: false,
      twinReplayPassed: true,
      refineActClean: true,
      signedReceipt: true,
    });
    expect(unsafe.tier).toBe("hard_block");
  });
});
