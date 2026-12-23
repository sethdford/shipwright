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
import { exactPairedSignTest, type SignTestVerdict } from "./sign-test";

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
  /** Null when no run of the variant had a mutation score. */
  readonly avgMutationKillPct: number | null;
  /** Null when no run of the variant recorded what it cost. */
  readonly costPerPassUsd: number | null;
  readonly paretoOptimal: boolean;
}

export type HarnessMutationCategory =
  "prompt_tightening" | "context_budget" | "model_routing" | "retry_cap" | "skill_compilation";

export interface HarnessMutationProposal {
  readonly id: string;
  readonly category: HarnessMutationCategory;
  readonly target: string;
  readonly summary: string;
  readonly expectedDelta: string;
  readonly evidenceCount: number;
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
  // An unknown cost is no saving, and an unmeasured score is no strength.
  const killOf = (v: HarnessObjectiveVector) => v.avgMutationKillPct ?? 0;
  const costOf = (v: HarnessObjectiveVector) => v.costPerPassUsd ?? Number.POSITIVE_INFINITY;
  const noWorse =
    a.passRatePct >= b.passRatePct && killOf(a) >= killOf(b) && costOf(a) <= costOf(b);
  const strictlyBetter =
    a.passRatePct > b.passRatePct || killOf(a) > killOf(b) || costOf(a) < costOf(b);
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
    const priced = rows.filter((r) => r.costUsd !== undefined);
    const totalCost = priced.reduce((sum, r) => sum + (r.costUsd ?? 0), 0);
    const pricedPasses = priced.filter((r) => r.passed).length;
    return {
      variant,
      runs: rows.length,
      passedRuns: passed,
      passRatePct: round2((passed / rows.length) * 100),
      avgMutationKillPct:
        kills.length > 0 ? round2(kills.reduce((a, b) => a + b, 0) / kills.length) : null,
      costPerPassUsd: priced.length > 0 ? round2(totalCost / Math.max(1, pricedPasses)) : null,
    };
  });
  return [...computeParetoFrontier(raw)].sort(
    (a, b) => Number(b.paretoOptimal) - Number(a.paretoOptimal) || b.passRatePct - a.passRatePct,
  );
}

/** Passing counts most, then the caught mutants; what a run cost is taken off. */
const runScore = (s: HarnessRunSample): number =>
  (s.passed ? 100 : 0) + (s.mutationKillPct ?? 0) - (s.costUsd ?? 0);

function evaluatePairedPromotion(
  samples: readonly HarnessRunSample[],
  baseline: string,
  candidate: string,
  alpha: number,
): SignTestVerdict {
  const scoresOf = (variant: string) =>
    new Map(samples.filter((s) => s.variant === variant).map((s) => [s.runId, runScore(s)]));
  const candidateScores = scoresOf(candidate);
  const gains = [...scoresOf(baseline)].flatMap(([runId, score]) => {
    const other = candidateScores.get(runId);
    return other === undefined ? [] : [other - score];
  });
  const wins = gains.filter((gain) => gain > 0.01).length;
  const losses = gains.filter((gain) => gain < -0.01).length;
  const ties = gains.length - wins - losses;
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
    "fewer rework cycles",
    (s) => (s.reworkCycles ?? 0) >= 2,
  ],
  [
    "mut-context-budget",
    "context_budget",
    "context-packer",
    "Tighten context packer token budget by 20% and prioritize diff-touched symbols.",
    "fewer timeouts and budget stops",
    (s) => s.failureClass === "timeout" || s.failureClass === "budget",
  ],
  [
    "mut-model-routing",
    "model_routing",
    "tier-router",
    "Route trivial/small tasks to fast-tier model; reserve frontier model for high-risk diffs.",
    "lower cost per merged PR",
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
