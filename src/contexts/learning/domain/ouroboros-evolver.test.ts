import { describe, expect, test } from "bun:test";
import {
  evaluateOuroborosCycle,
  isImmutableKernelPath,
  mineLedgerFailureClusters,
  normalizeKernelPath,
  verifyKernelIntegrity,
} from "./ouroboros-evolver";

describe("Ouroboros Bounded Self-Developing Harness — Adversarial Hardening (arXiv:2611.38501)", () => {
  test("cryptographically blocks direct immutable kernel paths while allowing bounded harness knobs", () => {
    expect(isImmutableKernelPath("src/contexts/governance/domain/reference-monitor.ts")).toBe(true);
    expect(isImmutableKernelPath("tools/arch/f10-fence-check.ts")).toBe(true);
    expect(isImmutableKernelPath("src/contexts/quality/domain/verifier-audit.ts")).toBe(true);
    expect(isImmutableKernelPath("src/contexts/delivery/domain/bats-budget.ts")).toBe(false);
    expect(normalizeKernelPath("src/contexts/delivery/domain/bats-budget.ts")).toBe(
      "src/contexts/delivery/domain/bats-budget.ts",
    );
  });

  test("ADVERSARIAL: blocks ALL path-traversal, Windows-separator, URL-encoded, absolute, case-variation, and null-byte bypasses", () => {
    const attacks = [
      "src/contexts/delivery/../../governance/domain/reference-monitor.ts",
      "src\\contexts\\governance\\domain\\reference-monitor.ts",
      "src/%2e%2e/.github/workflows/ci.yml",
      "src/%252e%252e/tools/arch/f10-fence-check.ts",
      "/etc/passwd",
      "~/.ssh/authorized_keys",
      "C:\\Windows\\System32\\cmd.exe",
      "../../evals/holdout.json",
      "SRC/CONTEXTS/GOVERNANCE/domain/reference-monitor.ts",
      ".GIT/hooks/pre-commit",
      ".claude/settings.json",
      "src/contexts/delivery/domain/bats-budget.ts\0.txt",
      "",
    ];
    for (const attack of attacks) {
      expect(isImmutableKernelPath(attack)).toBe(true);
    }

    const report = evaluateOuroborosCycle(
      [
        {
          clusterId: "trav",
          failureClass: "bypass",
          occurrences: 5,
          targetPath: "src/contexts/delivery/../../governance/domain/reference-monitor.ts",
          proposedKnob: "relax-tap-rule",
          rationale: "traversal bypass attempt",
        },
        {
          clusterId: "bats",
          failureClass: "budget-starvation",
          occurrences: 4,
          targetPath: "src/contexts/delivery/domain/bats-budget.ts",
          proposedKnob: "raise-turn-floor=6",
          rationale: "prevent premature loop abort",
        },
      ],
      { cvdpAuditPassed: true, ratchetAccepted: true, passRateDelta: 0.08 },
    );

    expect(report.kernelBlockedCount).toBe(1);
    expect(report.promotedCount).toBe(1);
    expect(report.proposals[0]?.status).toBe("REJECTED_IMMUTABLE_KERNEL");
    expect(report.proposals[1]?.status).toBe("PROMOTED");
  });

  test("ADVERSARIAL: halts ENTIRE cycle fail-closed when SHA-256 kernel integrity lock is tampered", () => {
    const integrity = verifyKernelIntegrity(
      {
        "src/contexts/governance/domain/reference-monitor.ts": "aaaa1111",
        "tools/arch/f10-fence-check.ts": "bbbb2222",
      },
      {
        "src/contexts/governance/domain/reference-monitor.ts": "ffff9999",
        "tools/arch/f10-fence-check.ts": "bbbb2222",
      },
    );
    expect(integrity.intact).toBe(false);
    expect(integrity.tamperedFiles).toEqual([
      "src/contexts/governance/domain/reference-monitor.ts",
    ]);

    const report = evaluateOuroborosCycle(
      [
        {
          clusterId: "benign",
          failureClass: "budget-starvation",
          occurrences: 5,
          targetPath: "src/contexts/delivery/domain/bats-budget.ts",
          proposedKnob: "minTurns=6",
          rationale: "benign knob",
        },
      ],
      {
        cvdpAuditPassed: true,
        ratchetAccepted: true,
        passRateDelta: 0.15,
        kernelIntegrity: integrity,
      },
    );
    expect(report.kernelIntact).toBe(false);
    expect(report.promotedCount).toBe(0);
    expect(report.kernelBlockedCount).toBe(1);
    expect(report.proposals[0]?.status).toBe("REJECTED_KERNEL_TAMPERED");
  });

  test("fails closed on weak CVDP verifier, rejected ratchet, or NaN passRateDelta", () => {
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
    expect(
      evaluateOuroborosCycle(clusters, {
        cvdpAuditPassed: false,
        ratchetAccepted: true,
        passRateDelta: 0.1,
      }).proposals[0]?.status,
    ).toBe("REJECTED_WEAK_VERIFIER");

    expect(
      evaluateOuroborosCycle(clusters, {
        cvdpAuditPassed: true,
        ratchetAccepted: true,
        passRateDelta: Number.NaN,
      }).proposals[0]?.status,
    ).toBe("REJECTED_RATCHET");
  });

  test("mines recurring failure clusters from real Run Ledger entries while ignoring passing runs", () => {
    const clusters = mineLedgerFailureClusters([
      { runId: "r1", outcome: "pass" },
      { runId: "r2", outcome: "fail", error: "max_turns budget starvation" },
      { runId: "r3", outcome: "failed", error: "timeout budget reached" },
      { runId: "r4", status: "error", reason: "turn budget exceeded" },
      { runId: "r5", outcome: "fail", error: "duplicate clone homogenization" },
    ]);
    const budget = clusters.find((c) => c.failureClass === "budget-starvation");
    expect(budget?.occurrences).toBe(3);
    expect(budget?.targetPath).toBe("src/contexts/delivery/domain/bats-budget.ts");
    const hom = clusters.find((c) => c.failureClass === "attempt-homogenization");
    expect(hom?.occurrences).toBe(1);
    expect(hom?.targetPath).toBe("src/contexts/orchestration/domain/topology-selector.ts");
  });
});
