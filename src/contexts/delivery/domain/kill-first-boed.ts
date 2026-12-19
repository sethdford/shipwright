/**
 * Pure F1 Kill-First Bayesian Optimal Experimental Design (BOED) Verification Ladder.
 *
 * Ports Theorem 9 from `sethdford/ai-research` (`noncanonical-codes-boed/lean/MixedCodesBOED.lean`):
 *   A two-stage Kill-First falsification assay of cost `c1` and kill probability `p_kill = 1 - p_pass`
 *   strictly dominates running an expensive verification stage of cost `c2` directly iff:
 *       c1 < p_kill * c2
 *
 * Multi-stage greedy optimal ordering ranks probes by descending kill-power per dollar
 * (`pKill / costUsd`), stopping immediately on the first falsification failure so cheap
 * deterministic checks (DecisionDiff, RefineAct, SpecLock, Z3) reject bad diffs before
 * expensive test suites, digital twins, or LLM peer reviews execute.
 */

export interface VerificationProbe {
  readonly id: string;
  readonly label: string;
  readonly costUsd: number;
  readonly pKill: number;
  readonly deterministic: boolean;
}

export interface PlannedProbeStep {
  readonly rank: number;
  readonly id: string;
  readonly label: string;
  readonly costUsd: number;
  readonly pKill: number;
  readonly deterministic: boolean;
  readonly killPerDollar: number;
  readonly survivalProbBefore: number;
  readonly expectedStageCostUsd: number;
  readonly costDominant: boolean;
}

export interface KillFirstLadderPlan {
  readonly steps: readonly PlannedProbeStep[];
  readonly flatCostUsd: number;
  readonly expectedBoedCostUsd: number;
  readonly expectedSavingsUsd: number;
  readonly expectedSavingsPct: number;
  readonly savingsMultiplier: number;
  readonly cumulativeKillProb: number;
}

export const DEFAULT_VERIFICATION_PROBES: readonly VerificationProbe[] = [
  {
    id: "decision-diff",
    label: "DecisionDiff Auditor",
    costUsd: 0.001,
    pKill: 0.25,
    deterministic: true,
  },
  {
    id: "refineact",
    label: "RefineAct Automaton",
    costUsd: 0.001,
    pKill: 0.2,
    deterministic: true,
  },
  {
    id: "spec-lock",
    label: "SpecLock Contract Check",
    costUsd: 0.002,
    pKill: 0.15,
    deterministic: true,
  },
  {
    id: "z3-prove",
    label: "Z3 SMT + Anti-Vacuity",
    costUsd: 0.005,
    pKill: 0.3,
    deterministic: true,
  },
  {
    id: "targeted-tests",
    label: "Targeted Unit Tests",
    costUsd: 0.02,
    pKill: 0.35,
    deterministic: true,
  },
  {
    id: "twin-chaos",
    label: "Ephemeral Twin Chaos",
    costUsd: 0.05,
    pKill: 0.25,
    deterministic: true,
  },
  {
    id: "llm-review",
    label: "Cross-Family LLM Review",
    costUsd: 0.25,
    pKill: 0.15,
    deterministic: false,
  },
];

function clampProb(p: number): number {
  if (!Number.isFinite(p)) return 0;
  return Math.max(0, Math.min(1, p));
}

function round6(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000;
}

/** Theorem 9 exact Kill-First dominance gate: `c1 < p_kill * c_remaining`. */
export function shouldKillEarly(
  stageCostUsd: number,
  remainingCostUsd: number,
  failureProb: number,
): boolean {
  const c1 = Math.max(0, stageCostUsd);
  const c2 = Math.max(0, remainingCostUsd);
  const pKill = clampProb(failureProb);
  return c1 < pKill * c2;
}

function probeScore(probe: VerificationProbe): number {
  return clampProb(probe.pKill) / Math.max(1e-6, Math.max(0, probe.costUsd));
}

/** Plans the optimal Kill-First BOED execution order and expected cost savings. */
export function planKillFirstLadder(
  probes: readonly VerificationProbe[] = DEFAULT_VERIFICATION_PROBES,
): KillFirstLadderPlan {
  const sorted = [...probes].sort((a, b) => {
    const diff = probeScore(b) - probeScore(a);
    if (Math.abs(diff) > 1e-9) return diff;
    if (a.deterministic !== b.deterministic) return a.deterministic ? -1 : 1;
    return a.costUsd - b.costUsd;
  });
  const flatCostUsd = round6(sorted.reduce((acc, p) => acc + Math.max(0, p.costUsd), 0));
  const { steps, expectedBoedCostUsd, survival } = computeLadderSteps(sorted, flatCostUsd);
  const expectedSavingsUsd = round6(Math.max(0, flatCostUsd - expectedBoedCostUsd));
  const expectedSavingsPct =
    flatCostUsd > 0 ? Math.round((expectedSavingsUsd / flatCostUsd) * 1000) / 10 : 0;
  const savingsMultiplier =
    expectedBoedCostUsd > 0 ? Math.round((flatCostUsd / expectedBoedCostUsd) * 100) / 100 : 1;
  return {
    steps,
    flatCostUsd,
    expectedBoedCostUsd,
    expectedSavingsUsd,
    expectedSavingsPct,
    savingsMultiplier,
    cumulativeKillProb: round6(1 - survival),
  };
}

function computeLadderSteps(
  sorted: readonly VerificationProbe[],
  flatCostUsd: number,
): { steps: PlannedProbeStep[]; expectedBoedCostUsd: number; survival: number } {
  const steps: PlannedProbeStep[] = [];
  let survival = 1;
  let expectedCost = 0;
  let remainingFlat = flatCostUsd;
  for (let i = 0; i < sorted.length; i++) {
    const p = sorted[i];
    if (!p) continue;
    const cost = Math.max(0, p.costUsd);
    const pKill = clampProb(p.pKill);
    remainingFlat = Math.max(0, remainingFlat - cost);
    const stageExpected = round6(survival * cost);
    expectedCost += stageExpected;
    steps.push({
      rank: i + 1,
      id: p.id,
      label: p.label,
      costUsd: cost,
      pKill,
      deterministic: p.deterministic,
      killPerDollar: Math.round(probeScore(p) * 100) / 100,
      survivalProbBefore: round6(survival),
      expectedStageCostUsd: stageExpected,
      costDominant: shouldKillEarly(cost, remainingFlat, pKill),
    });
    survival *= 1 - pKill;
  }
  return { steps, expectedBoedCostUsd: round6(expectedCost), survival };
}
