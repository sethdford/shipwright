/**
 * Self-Evolving Harness Optimizer (Frontier 2027 P4).
 * GEPA-style Reflective Pareto Evolution across (passRate, mutationKill, costPerPR)
 * gated by an exact binomial paired sign-test. Pure domain (F1).
 */
import {
  buildFailureGraph,
  type FailureGraphEvent,
  type FailureGraphReport,
} from "./failure-graph";

export interface HarnessRunSample {
  readonly runId: string;
  readonly variant: string;
  readonly passed: boolean;
  readonly mutationKillPct?: number;
  readonly costUsd?: number;
  readonly failureClass?: string;
  readonly file?: string;
  readonly symbol?: string;
  readonly model?: string;
  readonly reworkCycles?: number;
  readonly survivingMutants?: number;
  readonly ts?: string;
}

export interface HarnessObjectiveVector {
  readonly variant: string;
  readonly runs: number;
  readonly passedRuns: number;
  readonly passRatePct: number;
  readonly avgMutationKillPct: number;
  readonly costPerMergedPrUsd: number;
  readonly paretoOptimal: boolean;
}

export type HarnessMutationCategory =
  | "prompt_tightening"
  | "context_budget"
  | "model_routing"
  | "retry_cap"
  | "skill_compilation";

export interface HarnessMutationProposal {
  readonly id: string;
  readonly category: HarnessMutationCategory;
  readonly target: string;
  readonly summary: string;
  readonly expectedDelta: string;
  readonly evidenceCount: number;
}

export interface SignTestVerdict {
  readonly candidate: string;
  readonly baseline: string;
  readonly wins: number;
  readonly losses: number;
  readonly ties: number;
  readonly pValue: number;
  readonly alpha: number;
  readonly promoted: boolean;
  readonly reason: string;
}

export interface HarnessEvolveReport {
  readonly totalSamples: number;
  readonly variants: readonly HarnessObjectiveVector[];
  readonly paretoFrontier: readonly string[];
  readonly failureDistribution: Readonly<Record<string, number>>;
  readonly proposals: readonly HarnessMutationProposal[];
  readonly promotion?: SignTestVerdict;
  readonly failureGraph: FailureGraphReport;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

function dominates(a: HarnessObjectiveVector, b: HarnessObjectiveVector): boolean {
  const noWorse =
    a.passRatePct >= b.passRatePct &&
    a.avgMutationKillPct >= b.avgMutationKillPct &&
    a.costPerMergedPrUsd <= b.costPerMergedPrUsd;
  const strictlyBetter =
    a.passRatePct > b.passRatePct ||
    a.avgMutationKillPct > b.avgMutationKillPct ||
    a.costPerMergedPrUsd < b.costPerMergedPrUsd;
  return noWorse && strictlyBetter;
}

export function computeParetoFrontier(
  vectors: readonly Omit<HarnessObjectiveVector, "paretoOptimal">[],
): readonly HarnessObjectiveVector[] {
  const full = vectors.map((v) => ({ ...v, paretoOptimal: true }));
  return full.map((v) => ({
    ...v,
    paretoOptimal: !full.some((other) => other.variant !== v.variant && dominates(other, v)),
  }));
}

function binomialCdfTail(k: number, n: number): number {
  if (n <= 0) return 1;
  let sum = 0;
  let coeff = 1;
  for (let i = 0; i <= n; i++) {
    if (i > 0) coeff = (coeff * (n - i + 1)) / i;
    if (i >= k) sum += coeff;
  }
  return Math.min(1, sum * 0.5 ** n);
}

/** Exact one-sided binomial paired sign-test with zero-regression guard. */
export function exactPairedSignTest(
  wins: number,
  losses: number,
  ties: number,
  candidate: string,
  baseline: string,
  alpha = 0.05,
): SignTestVerdict {
  const n = wins + losses;
  const pValue = n === 0 ? 1 : Number(binomialCdfTail(wins, n).toFixed(4));
  const promoted = n > 0 && wins > losses && losses === 0 && pValue <= alpha;
  const reason = promoted
    ? `Promoted '${candidate}' over '${baseline}': ${wins} wins, 0 regressions (p=${pValue} <= ${alpha}).`
    : losses > 0
      ? `Rejected '${candidate}': ${losses} regression(s) vs '${baseline}' (wins=${wins}, p=${pValue}).`
      : `Hold '${candidate}': insufficient evidence (wins=${wins}, n=${n}, p=${pValue} > ${alpha}).`;
  return { candidate, baseline, wins, losses, ties, pValue, alpha, promoted, reason };
}

function summarizeVariants(
  samples: readonly HarnessRunSample[],
): readonly HarnessObjectiveVector[] {
  const byVar = new Map<string, HarnessRunSample[]>();
  for (const s of samples) {
    const list = byVar.get(s.variant) ?? [];
    list.push(s);
    byVar.set(s.variant, list);
  }
  const raw = [...byVar.entries()].map(([variant, rows]) => {
    const passed = rows.filter((r) => r.passed).length;
    const kills = rows.map((r) => r.mutationKillPct).filter((n): n is number => n !== undefined);
    const avgKill = kills.length > 0 ? kills.reduce((a, b) => a + b, 0) / kills.length : 0;
    const totalCost = rows.reduce((a, r) => a + (r.costUsd ?? 0), 0);
    return {
      variant,
      runs: rows.length,
      passedRuns: passed,
      passRatePct: round2((passed / rows.length) * 100),
      avgMutationKillPct: round2(avgKill),
      costPerMergedPrUsd: round2(passed > 0 ? totalCost / passed : totalCost),
    };
  });
  return [...computeParetoFrontier(raw)].sort(
    (a, b) => Number(b.paretoOptimal) - Number(a.paretoOptimal) || b.passRatePct - a.passRatePct,
  );
}

function evaluatePairedPromotion(
  samples: readonly HarnessRunSample[],
  baseline: string,
  candidate: string,
  alpha: number,
): SignTestVerdict {
  const baseByRun = new Map<string, HarnessRunSample>();
  const candByRun = new Map<string, HarnessRunSample>();
  for (const s of samples) {
    if (s.variant === baseline) baseByRun.set(s.runId, s);
    if (s.variant === candidate) candByRun.set(s.runId, s);
  }
  let wins = 0;
  let losses = 0;
  let ties = 0;
  for (const [runId, base] of baseByRun) {
    const cand = candByRun.get(runId);
    if (!cand) continue;
    const bScore = (base.passed ? 100 : 0) + (base.mutationKillPct ?? 0) - (base.costUsd ?? 0);
    const cScore = (cand.passed ? 100 : 0) + (cand.mutationKillPct ?? 0) - (cand.costUsd ?? 0);
    if (cScore > bScore + 0.01) wins += 1;
    else if (bScore > cScore + 0.01) losses += 1;
    else ties += 1;
  }
  return exactPairedSignTest(wins, losses, ties, candidate, baseline, alpha);
}

const MUTATION_RULES: readonly (readonly [
  string,
  HarnessMutationCategory,
  string,
  string,
  string,
  (s: HarnessRunSample) => boolean,
])[] = [
  [
    "mut-prompt-tightening",
    "prompt_tightening",
    "builder-system-prompt",
    "Inject acceptance spec checklist and mutation-kill reminder into builder prompt.",
    "-30% rework cycles",
    (s) => (s.reworkCycles ?? 0) >= 2,
  ],
  [
    "mut-context-budget",
    "context_budget",
    "context-packer",
    "Tighten context packer token budget by 20% and prioritize diff-touched symbols.",
    "-25% timeout/budget aborts",
    (s) => s.failureClass === "timeout" || s.failureClass === "budget",
  ],
  [
    "mut-model-routing",
    "model_routing",
    "tier-router",
    "Route trivial/small tasks to fast-tier model; reserve frontier model for high-risk diffs.",
    "-35% cost per merged PR",
    (s) => (s.costUsd ?? 0) >= 2.5,
  ],
];

export function proposeHarnessMutations(
  samples: readonly HarnessRunSample[],
  graph: FailureGraphReport,
): readonly HarnessMutationProposal[] {
  const out: HarnessMutationProposal[] = [];
  for (const [id, category, target, summary, expectedDelta, match] of MUTATION_RULES) {
    const evidenceCount = samples.filter(match).length;
    if (evidenceCount > 0)
      out.push({ id, category, target, summary, expectedDelta, evidenceCount });
  }
  for (const cand of graph.skillCandidates.slice(0, 3)) {
    out.push({
      id: `mut-skill-${cand.suggestedSkillName}`,
      category: "skill_compilation",
      target: cand.file,
      summary: `Compile deterministic skill '${cand.suggestedSkillName}' for '${cand.dominantFailureClass}'.`,
      expectedDelta: `Eliminate ${cand.occurrences}x recurring LLM failure loop`,
      evidenceCount: cand.occurrences,
    });
  }
  return out;
}

function collectFailures(samples: readonly HarnessRunSample[]): {
  failureDistribution: Record<string, number>;
  graphEvents: FailureGraphEvent[];
} {
  const failureDistribution: Record<string, number> = {};
  const graphEvents: FailureGraphEvent[] = [];
  for (const s of samples) {
    if (!s.passed) {
      const cls = s.failureClass ?? "unclassified";
      failureDistribution[cls] = (failureDistribution[cls] ?? 0) + 1;
    }
    if (s.file && (!s.passed || (s.survivingMutants ?? 0) > 0)) {
      graphEvents.push({
        ts: s.ts,
        runId: s.runId,
        file: s.file,
        symbol: s.symbol,
        failureClass: s.failureClass,
        survivingMutants: s.survivingMutants,
        resolved: s.passed,
      });
    }
  }
  return { failureDistribution, graphEvents };
}

export function evolveHarness(
  samples: readonly HarnessRunSample[],
  options?: {
    readonly baselineVariant?: string;
    readonly candidateVariant?: string;
    readonly alpha?: number;
  },
): HarnessEvolveReport {
  const variants = summarizeVariants(samples);
  const paretoFrontier = variants.filter((v) => v.paretoOptimal).map((v) => v.variant);
  const { failureDistribution, graphEvents } = collectFailures(samples);
  const failureGraph = buildFailureGraph(graphEvents);
  const proposals = proposeHarnessMutations(samples, failureGraph);
  const promotion =
    options?.baselineVariant && options?.candidateVariant
      ? evaluatePairedPromotion(
          samples,
          options.baselineVariant,
          options.candidateVariant,
          options.alpha ?? 0.05,
        )
      : undefined;
  return {
    totalSamples: samples.length,
    variants,
    paretoFrontier,
    failureDistribution,
    proposals,
    ...(promotion ? { promotion } : {}),
    failureGraph,
  };
}
