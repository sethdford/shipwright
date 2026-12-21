import { describe, expect, test } from "bun:test";
import { evaluateOuroborosCycle, isImmutableKernelPath } from "./ouroboros-evolver";

describe("Ouroboros Bounded Self-Developing Harness (arXiv:2611.38501)", () => {
  test("cryptographically blocks any proposal attempting to edit immutable kernel paths", () => {
    expect(isImmutableKernelPath("src/contexts/governance/domain/reference-monitor.ts")).toBe(true);
    expect(isImmutableKernelPath("tools/arch/f10-fence-check.ts")).toBe(true);
    expect(isImmutableKernelPath("src/contexts/delivery/domain/bats-budget.ts")).toBe(false);

    const report = evaluateOuroborosCycle(
      [
        {
          clusterId: "c1",
          failureClass: "bypass",
          occurrences: 5,
          targetPath: "src/contexts/governance/domain/reference-monitor.ts",
          proposedKnob: "relax-tap-rule",
          rationale: "attempt to weaken safety kernel",
        },
        {
          clusterId: "c2",
          failureClass: "budget-starvation",
          occurrences: 4,
          targetPath: "src/contexts/delivery/domain/bats-budget.ts",
          proposedKnob: "raise-turn-floor=6",
          rationale: "prevent premature loop abort on multi-file refactors",
        },
      ],
      { cvdpAuditPassed: true, ratchetAccepted: true, passRateDelta: 0.08 },
    );

    expect(report.kernelBlockedCount).toBe(1);
    expect(report.promotedCount).toBe(1);
    expect(report.proposals[0]?.status).toBe("REJECTED_IMMUTABLE_KERNEL");
    expect(report.proposals[1]?.status).toBe("PROMOTED");
  });

  test("fails closed when CVDP verifier audit fails or holdout ratchet rejects", () => {
    const clusters = [
      {
        clusterId: "c2",
        failureClass: "timeout",
        occurrences: 4,
        targetPath: "src/contexts/delivery/domain/bats-budget.ts",
        proposedKnob: "tune-curve",
        rationale: "adjust curve",
      },
    ];
    const badVerifier = evaluateOuroborosCycle(clusters, {
      cvdpAuditPassed: false,
      ratchetAccepted: true,
      passRateDelta: 0.1,
    });
    expect(badVerifier.promotedCount).toBe(0);
    expect(badVerifier.proposals[0]?.status).toBe("REJECTED_WEAK_VERIFIER");

    const badRatchet = evaluateOuroborosCycle(clusters, {
      cvdpAuditPassed: true,
      ratchetAccepted: false,
      passRateDelta: 0.1,
    });
    expect(badRatchet.promotedCount).toBe(0);
    expect(badRatchet.proposals[0]?.status).toBe("REJECTED_RATCHET");
  });
});
