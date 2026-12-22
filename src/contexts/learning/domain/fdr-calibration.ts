/**
 * Pure F1 Benjamini-Hochberg FDR Calibration, Correlated-Grader Selection Bias,
 * and Negative-EV Genome Slashing.
 *
 * Ports formal results from `sethdford/ai-research`:
 * - `claude-conjectures-audit/lean/SelectionBias.lean` & `jades-overdensity-audit/lean/OverdensityBias.lean`:
 *   - Naive multiple testing across N null candidates yields E[FP] = N * alpha.
 *   - Correlated multi-stage graders degrade two-stage FP rate from `alpha1 * alpha2`
 *     (independent) toward `min(alpha1, alpha2)` (correlated).
 *   - Benjamini-Hochberg step-up procedure controls False Discovery Rate at level q.
 * - `swarm-governance-audit/lean/SwarmBFT.lean`:
 *   - Negative-EV slashing penalizes spec-gaming genomes below promotion viability.
 */
import type { HarnessRunSample } from "./harness-evolve";
import type { ScaffoldGenome } from "./mgm-evolve";
import { exactPairedSignTest } from "./sign-test";

export interface FdrCandidate {
  readonly id: string;
  readonly pValue: number;
}

export interface FdrEntry {
  readonly id: string;
  readonly pValue: number;
  readonly rank: number;
  readonly bhThreshold: number;
  readonly approved: boolean;
}

export interface BenjaminiHochbergReport {
  readonly q: number;
  readonly totalTested: number;
  readonly expectedNullFalsePositives: number;
  readonly approvedIds: readonly string[];
  readonly rejectedIds: readonly string[];
  readonly entries: readonly FdrEntry[];
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(0, Math.min(1, value));
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function buildFdrEntries(
  sorted: readonly { readonly id: string; readonly pValue: number }[],
  targetQ: number,
): FdrEntry[] {
  const m = sorted.length;
  let maxPassingRank = 0;
  for (let i = 0; i < m; i++) {
    const item = sorted[i];
    if (item && item.pValue <= ((i + 1) / m) * targetQ) maxPassingRank = i + 1;
  }
  return sorted.map((item, i) => {
    const rank = i + 1;
    return {
      id: item.id,
      pValue: round4(item.pValue),
      rank,
      bhThreshold: round4((rank / m) * targetQ),
      approved: rank <= maxPassingRank,
    };
  });
}

/**
 * Exact Benjamini-Hochberg step-up FDR control at target rate `q` (default 0.05).
 * Sorts `m` p-values ascending, finds largest rank `k` with `p_(k) <= (k / m) * q`,
 * and approves ranks `1..k` while holding back noisy winner's-curse promotions.
 */
export function applyBenjaminiHochbergFdr(
  candidates: readonly FdrCandidate[],
  q = 0.05,
): BenjaminiHochbergReport {
  const targetQ = clampUnit(q);
  const m = candidates.length;
  if (m === 0) {
    return {
      q: targetQ,
      totalTested: 0,
      expectedNullFalsePositives: 0,
      approvedIds: [],
      rejectedIds: [],
      entries: [],
    };
  }
  const sorted = [...candidates]
    .map((c) => ({ id: c.id, pValue: clampUnit(c.pValue) }))
    .sort((a, b) => (a.pValue !== b.pValue ? a.pValue - b.pValue : a.id.localeCompare(b.id)));
  const entries = buildFdrEntries(sorted, targetQ);
  return {
    q: targetQ,
    totalTested: m,
    expectedNullFalsePositives: round4(m * targetQ),
    approvedIds: entries.filter((e) => e.approved).map((e) => e.id),
    rejectedIds: entries.filter((e) => !e.approved).map((e) => e.id),
    entries,
  };
}

/**
 * Correlated two-stage grader false-positive rate (SelectionBias.lean Theorem 4).
 * At rho=0 (independent graders), FP = alpha1 * alpha2.
 * At rho=1 (identical/shared-backbone graders), FP = min(alpha1, alpha2).
 */
export function correlatedGraderFpRate(alpha1: number, alpha2: number, rho: number): number {
  const a1 = clampUnit(alpha1);
  const a2 = clampUnit(alpha2);
  const r = clampUnit(rho);
  const independent = a1 * a2;
  const fullyCorrelated = Math.min(a1, a2);
  return round4(independent + r * (fullyCorrelated - independent));
}

/**
 * Applies negative-EV fitness slashing to a genome caught gaming specs,
 * tests, or verifier checks, blocking promotion and recording a permanent directive.
 */
export function slashSpecGamingGenome(
  genome: ScaffoldGenome,
  penalty = 35,
  reason = "spec_gaming",
): ScaffoldGenome {
  const slash = Math.max(0, penalty);
  const nextScores: Record<string, number> = {};
  for (const [cat, score] of Object.entries(genome.taskScores)) {
    nextScores[cat] = Math.round(Math.max(0, score - slash) * 100) / 100;
  }
  const tag = `[slashed:${reason}]`;
  const directives = genome.promptDirectives.includes(tag)
    ? [...genome.promptDirectives]
    : [...genome.promptDirectives, tag].slice(-12);
  return {
    ...genome,
    promptDirectives: directives,
    taskScores: nextScores,
    fitness: Math.round(Math.max(0, genome.fitness - slash) * 100) / 100,
  };
}

/** Computes BH-FDR calibration across all candidate harness variants versus a baseline. */
/** Per variant, whether each of its runs passed. */
function runsByVariant(
  samples: readonly HarnessRunSample[],
): ReadonlyMap<string, ReadonlyMap<string, boolean>> {
  const variants = new Map<string, Map<string, boolean>>();
  for (const s of samples) {
    const runs = variants.get(s.variant) ?? new Map<string, boolean>();
    variants.set(s.variant, runs.set(s.runId, s.passed));
  }
  return variants;
}

export function evaluateMultiVariantFdr(
  samples: readonly HarnessRunSample[],
  baselineVariant: string,
  q = 0.05,
): BenjaminiHochbergReport {
  const variants = runsByVariant(samples);
  const baseline = variants.get(baselineVariant) ?? new Map<string, boolean>();
  const candidates = [...variants]
    .filter(([variant]) => variant !== baselineVariant)
    .map(([variant, runs]): FdrCandidate => {
      const pairs = [...runs].filter(([runId]) => baseline.has(runId));
      const wins = pairs.filter(([runId, passed]) => passed && !baseline.get(runId)).length;
      const losses = pairs.filter(([runId, passed]) => !passed && baseline.get(runId)).length;
      const ties = pairs.length - wins - losses;
      const verdict = exactPairedSignTest(wins, losses, ties, variant, baselineVariant, q);
      return { id: variant, pValue: verdict.pValue };
    });
  return applyBenjaminiHochbergFdr(candidates, q);
}
