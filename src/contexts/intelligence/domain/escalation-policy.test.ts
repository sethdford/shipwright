import { describe, expect, test } from "bun:test";
import { assessAutonomyDecision, renderAutonomyDecision } from "./escalation-policy";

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

  test("emits crisp 30s human decision brief when spec ambiguity exists", () => {
    const d = assessAutonomyDecision({
      title: "Change billing proration rule",
      filesChanged: 5,
      linesChanged: 140,
      touchesProtectedSurface: false,
      openAmbiguities: ["Should mid-cycle downgrades refund immediately or credit next invoice?"],
      formalProofPassed: true,
      twinReplayPassed: true,
      refineActClean: true,
      signedReceipt: true,
    });
    expect(d.tier).toBe("human_brief");
    expect(d.humanBrief?.questions).toHaveLength(1);
    expect(renderAutonomyDecision(d)).toContain("30s Decision Brief");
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
