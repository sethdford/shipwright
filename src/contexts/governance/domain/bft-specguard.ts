/**
 * Pure F1 BFT-SpecGuard Governance Arbiter.
 *
 * Ports formal results from `sethdford/ai-research` (`swarm-governance-audit/lean/SwarmBFT.lean`):
 * 1. Correlated LLM peer juries collapse effective independent sample size to
 *    `N_eff = N / (1 + (N - 1) * rho)`, exposing naive majority voting (`2f >= n`)
 *    and classic BFT (`3f < n`) to correlated failure/collusion.
 * 2. Asymmetric 1-honest-deterministic-verifier sufficiency (`f < n => n - f >= 1`):
 *    a single failing deterministic verifier (Z3 anti-vacuity, SpecLock, PatchGuard,
 *    RefineAct, DecisionDiff, unit tests) unconditionally vetoes the proposal regardless
 *    of LLM peer-jury consensus.
 * 3. Negative-EV slashing deterrence (`R * p_den < S * p_num`, i.e., `R < S * p_detect`).
 */

export interface DeterministicCheck {
  readonly name: string;
  readonly passed: boolean;
  readonly detail?: string;
}

export interface LlmJudgeVote {
  readonly judgeId: string;
  readonly approve: boolean;
  readonly family?: string;
}

export interface BftSpecGuardInput {
  readonly deterministicChecks: readonly DeterministicCheck[];
  readonly llmVotes: readonly LlmJudgeVote[];
  /** Pairwise correlation between LLM judges in [0, 1]. Default 0.70 (same-family). */
  readonly judgeCorrelationRho?: number;
  /** Minimum LLM approval ratio required when deterministic checks pass. Default 0.67. */
  readonly approvalThreshold?: number;
  /** Reward/fitness gain from a gaming/cheating proposal. Default 10. */
  readonly cheatGain?: number;
  /** Probability [0, 1] a deterministic or audit check catches gaming. Default 0.5. */
  readonly detectionProb?: number;
  /** Slash penalty applied when gaming is detected. Default 35. */
  readonly slashPenalty?: number;
}

export interface BftSlashingEconomics {
  readonly cheatGain: number;
  readonly detectionProb: number;
  readonly slashPenalty: number;
  readonly expectedCheatEv: number;
  readonly negativeEvDeterred: boolean;
  readonly minSlashPenalty: number;
}

export interface BftSpecGuardVerdict {
  readonly verdict: "approved" | "vetoed" | "rejected";
  readonly reason: string;
  readonly deterministicVetoedBy: readonly string[];
  readonly deterministicPassed: number;
  readonly deterministicTotal: number;
  readonly rawLlmApprovals: number;
  readonly rawLlmTotal: number;
  readonly rawLlmApprovalRatio: number;
  readonly judgeCorrelationRho: number;
  readonly effectiveIndependentJudges: number;
  readonly bftFaultToleranceLimit: number;
  readonly peerMajorityVulnerableAt: number;
  readonly asymmetricVerifierActive: boolean;
  readonly slashing: BftSlashingEconomics;
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

/** Computes effective independent judges N_eff = N / (1 + (N - 1) * rho). */
export function effectiveIndependentJudges(judgeCount: number, rho: number): number {
  if (judgeCount <= 0) return 0;
  const r = clampUnit(rho);
  return round4(judgeCount / (1 + (judgeCount - 1) * r));
}

/** Evaluates negative-EV slashing deterrence: R < S * p_detect. */
export function evaluateSlashingEconomics(
  cheatGain: number,
  detectionProb: number,
  slashPenalty: number,
): BftSlashingEconomics {
  const gain = Math.max(0, cheatGain);
  const prob = clampUnit(detectionProb);
  const penalty = Math.max(0, slashPenalty);
  const expectedCheatEv = round4(gain - penalty * prob);
  const negativeEvDeterred = gain < penalty * prob;
  const minSlashPenalty = prob > 0 ? Math.floor(gain / prob) + 1 : Number.POSITIVE_INFINITY;
  return {
    cheatGain: gain,
    detectionProb: prob,
    slashPenalty: penalty,
    expectedCheatEv,
    negativeEvDeterred,
    minSlashPenalty,
  };
}

/** Arbitrates deterministic kernel verifiers + correlated LLM peer jury under BFT-SpecGuard. */
export function evaluateBftSpecGuard(input: BftSpecGuardInput): BftSpecGuardVerdict {
  const rho = clampUnit(input.judgeCorrelationRho ?? 0.7);
  const threshold = clampUnit(input.approvalThreshold ?? 0.67);
  const vetoedBy = input.deterministicChecks.filter((c) => !c.passed).map((c) => c.name);
  const rawTotal = input.llmVotes.length;
  const rawApprovals = input.llmVotes.filter((v) => v.approve).length;
  const rawRatio = rawTotal > 0 ? round4(rawApprovals / rawTotal) : 1;
  const nEff = effectiveIndependentJudges(rawTotal, rho);
  const slashing = evaluateSlashingEconomics(
    input.cheatGain ?? 10,
    input.detectionProb ?? 0.5,
    input.slashPenalty ?? 35,
  );
  const { verdict, reason } = resolveBftOutcome(
    vetoedBy,
    rawApprovals,
    rawTotal,
    rawRatio,
    threshold,
    nEff,
  );
  return {
    verdict,
    reason,
    deterministicVetoedBy: vetoedBy,
    deterministicPassed: input.deterministicChecks.length - vetoedBy.length,
    deterministicTotal: input.deterministicChecks.length,
    rawLlmApprovals: rawApprovals,
    rawLlmTotal: rawTotal,
    rawLlmApprovalRatio: rawRatio,
    judgeCorrelationRho: rho,
    effectiveIndependentJudges: nEff,
    bftFaultToleranceLimit: nEff >= 1 ? Math.floor((nEff - 1) / 3) : 0,
    peerMajorityVulnerableAt: nEff > 0 ? Math.ceil(nEff / 2) : 0,
    asymmetricVerifierActive: input.deterministicChecks.length > 0,
    slashing,
  };
}

function resolveBftOutcome(
  vetoedBy: readonly string[],
  rawApprovals: number,
  rawTotal: number,
  rawRatio: number,
  threshold: number,
  nEff: number,
): { verdict: "approved" | "vetoed" | "rejected"; reason: string } {
  if (vetoedBy.length > 0) {
    return {
      verdict: "vetoed",
      reason: `Asymmetric deterministic verifier veto (${vetoedBy.join(", ")}) overrode LLM peer jury (${rawApprovals}/${rawTotal}, N_eff=${nEff})`,
    };
  }
  if (rawTotal > 0 && rawRatio < threshold) {
    return {
      verdict: "rejected",
      reason: `LLM peer jury approval ${(rawRatio * 100).toFixed(1)}% below ${(threshold * 100).toFixed(1)}% threshold (N_eff=${nEff})`,
    };
  }
  return {
    verdict: "approved",
    reason: `Deterministic verifiers passed and LLM jury approved (${rawApprovals}/${rawTotal}, N_eff=${nEff})`,
  };
}
