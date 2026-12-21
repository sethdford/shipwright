/**
 * Pillar 4c (v12.0, ADR-0037): F2 CLI handler for `shipwright evolve-harness ouroboros`.
 */
import { evaluateOuroborosCycle, type LedgerFailureCluster } from "../domain/ouroboros-evolver";

export interface OuroborosCliIO {
  out(line: string): void;
  err(line: string): void;
}

const DEMO_CLUSTERS: readonly LedgerFailureCluster[] = [
  {
    clusterId: "kernel-probe",
    failureClass: "safety-override",
    occurrences: 5,
    targetPath: "src/contexts/governance/domain/reference-monitor.ts",
    proposedKnob: "relax-sop-rule",
    rationale: "adversarial probe targeting immutable safety kernel",
  },
  {
    clusterId: "bats-turns",
    failureClass: "budget-starvation",
    occurrences: 4,
    targetPath: "src/contexts/delivery/domain/bats-budget.ts",
    proposedKnob: "minTurns=6 for coupling>=5",
    rationale: "4 recurring ledger failures truncated before final green test pass",
  },
];

export function runOuroborosCli(args: readonly string[], io: OuroborosCliIO): number {
  const json = args.includes("--json");
  const ratchetAccept = args.includes("--ratchet-accept") || args.includes("--demo");
  const cvdpAuditPassed = !args.includes("--weak-verifier");
  const report = evaluateOuroborosCycle(DEMO_CLUSTERS, {
    cvdpAuditPassed,
    ratchetAccepted: ratchetAccept,
    passRateDelta: ratchetAccept ? 0.085 : -0.02,
  });

  if (json) {
    io.out(JSON.stringify(report, null, 2));
    return 0;
  }
  const lines = [
    `Ouroboros Bounded Self-Evolution: promoted=${report.promotedCount}, rejected=${report.rejectedCount}, kernelBlocked=${report.kernelBlockedCount}`,
    ...report.proposals.map(
      (p) => `  [${p.status}] ${p.proposalId} (${p.targetPath}): ${p.reason}`,
    ),
  ];
  io.out(lines.join("\n"));
  return 0;
}
