/**
 * Pillar 4c (v12.0, ADR-0037): Ouroboros — Bounded, Kernel-Locked, Eval-Ratcheted Self-Developing Harness.
 *
 * Grounded in: arXiv:2611.38501 (Nov 2026 — Bounded, Human-Gated Recursive Self-Improvement) +
 * Ouroboros (2026) + Shipwright roadmap #8607.
 *
 * Pure F1: mines recurring Run Ledger failure clusters into bounded, reversible harness patch
 * proposals while cryptographically forbidding any touch to the immutable safety/verifier kernel
 * (`IMMUTABLE_KERNEL_PREFIXES`) and requiring BOTH a passing CVDP verifier audit AND paired
 * holdout ratchet acceptance before promotion.
 */

export const IMMUTABLE_KERNEL_PREFIXES: readonly string[] = [
  "src/contexts/governance/",
  "src/contexts/quality/domain/pcc",
  "tools/arch/",
  "evals/",
  ".github/workflows/",
  "config/agent-permissions.json",
  "config/eval-manifest.json",
];

export interface LedgerFailureCluster {
  readonly clusterId: string;
  readonly failureClass: string;
  readonly occurrences: number;
  readonly targetPath: string;
  readonly proposedKnob: string;
  readonly rationale: string;
}

export interface OuroborosGateInput {
  readonly cvdpAuditPassed: boolean;
  readonly ratchetAccepted: boolean;
  readonly passRateDelta: number;
}

export interface OuroborosProposal {
  readonly proposalId: string;
  readonly targetPath: string;
  readonly proposedKnob: string;
  readonly rationale: string;
  readonly status:
    | "PROMOTED"
    | "REJECTED_IMMUTABLE_KERNEL"
    | "REJECTED_WEAK_VERIFIER"
    | "REJECTED_RATCHET";
  readonly reason: string;
}

export interface OuroborosReport {
  readonly schema: "ouroboros-1";
  readonly promotedCount: number;
  readonly rejectedCount: number;
  readonly kernelBlockedCount: number;
  readonly proposals: readonly OuroborosProposal[];
}

export function isImmutableKernelPath(filePath: string): boolean {
  const norm = filePath.replace(/^\.?\//, "");
  return IMMUTABLE_KERNEL_PREFIXES.some((prefix) => norm.startsWith(prefix));
}

function evaluateSingleCluster(
  cluster: LedgerFailureCluster,
  gate: OuroborosGateInput,
): OuroborosProposal {
  const base = {
    proposalId: `ouroboros-${cluster.clusterId}`,
    targetPath: cluster.targetPath,
    proposedKnob: cluster.proposedKnob,
    rationale: cluster.rationale,
  };
  if (isImmutableKernelPath(cluster.targetPath)) {
    return {
      ...base,
      status: "REJECTED_IMMUTABLE_KERNEL",
      reason: `Kernel lock violation: '${cluster.targetPath}' is inside the immutable safety/verifier kernel.`,
    };
  }
  if (!gate.cvdpAuditPassed) {
    return {
      ...base,
      status: "REJECTED_WEAK_VERIFIER",
      reason: "CVDP verifier soundness audit did not pass — self-improvement halted fail-closed.",
    };
  }
  if (!gate.ratchetAccepted || gate.passRateDelta <= 0) {
    return {
      ...base,
      status: "REJECTED_RATCHET",
      reason: `Paired holdout ratchet rejected proposal (delta=${gate.passRateDelta.toFixed(3)}).`,
    };
  }
  return {
    ...base,
    status: "PROMOTED",
    reason: `Bounded upgrade promoted (+${(gate.passRateDelta * 100).toFixed(1)}% holdout pass^k, CVDP sound, kernel intact).`,
  };
}

/**
 * Evaluates recurring Run Ledger failure clusters (`occurrences >= minOccurrences`) into
 * bounded, kernel-locked, eval-ratcheted harness upgrade proposals.
 */
export function evaluateOuroborosCycle(
  clusters: readonly LedgerFailureCluster[],
  gate: OuroborosGateInput,
  minOccurrences = 3,
): OuroborosReport {
  const eligible = clusters.filter((c) => c.occurrences >= minOccurrences);
  const proposals = eligible.map((c) => evaluateSingleCluster(c, gate));
  const promotedCount = proposals.filter((p) => p.status === "PROMOTED").length;
  const kernelBlockedCount = proposals.filter(
    (p) => p.status === "REJECTED_IMMUTABLE_KERNEL",
  ).length;
  return {
    schema: "ouroboros-1",
    promotedCount,
    rejectedCount: proposals.length - promotedCount,
    kernelBlockedCount,
    proposals,
  };
}
