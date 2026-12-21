/**
 * Pillar 4b (v12.0, ADR-0037): Difficulty-Aware Topology Selector & Anti-Homogenization Router.
 *
 * Grounded in:
 *  - arXiv:2609.13890 (Nov 2026) — "Learning How Much to Collaborate: Difficulty-Aware Topology Selection"
 *  - arXiv:2610.09824 (Oct 2026) — "Homogenization in Multi-Agent Systems"
 *
 * Pure F1: selects the minimum-cost effective execution topology (`single` -> `builder_critic` ->
 * `divergent_tournament` -> `blackboard_swarm` -> `wave_campaign`) and detects homogeneous parallel
 * attempts via pairwise token-shingle Jaccard similarity, issuing orthogonal re-seed directives.
 */

export type ExecutionTopology =
  "single" | "builder_critic" | "divergent_tournament" | "blackboard_swarm" | "wave_campaign";

export interface TopologySignals {
  readonly estimatedFiles: number;
  readonly astCouplingDegree: number; // 0..20 cross-module import fanout
  readonly ambiguityScore: number; // 0..1 (higher = more ambiguous)
  readonly ledgerPriorPassRate: number; // 0..1 historical pass rate on similar tasks
  readonly budgetUsd: number;
}

export interface TopologyDecision {
  readonly schema: "topology-1";
  readonly topology: ExecutionTopology;
  readonly workers: number;
  readonly difficultyScore: number; // 0..100
  readonly reason: string;
  readonly strategySeeds: readonly string[];
}

export interface AttemptArtifact {
  readonly attemptId: string;
  readonly diffText: string;
  readonly strategy: string;
}

export interface HomogenizationPair {
  readonly a: string;
  readonly b: string;
  readonly jaccardSimilarity: number;
}

export interface HomogenizationReport {
  readonly schema: "homogenization-1";
  readonly homogenized: boolean;
  readonly maxSimilarity: number;
  readonly redundantPairs: readonly HomogenizationPair[];
  readonly reseedDirectives: readonly string[];
}

const STRATEGY_SEEDS: readonly string[] = [
  "minimal-local-fix",
  "contract-first-refactor",
  "state-machine-guard",
  "inverse-fault-isolation",
];

function clamp(v: number, lo: number, hi: number, fallback = lo): number {
  if (!Number.isFinite(v)) return fallback;
  return Math.max(lo, Math.min(hi, v));
}

const TOPOLOGY_TIERS: ReadonlyArray<{
  readonly maxDifficulty: number;
  readonly topology: ExecutionTopology;
  readonly workers: number;
  readonly reason: string;
}> = [
  {
    maxDifficulty: 24,
    topology: "single",
    workers: 1,
    reason: "Low complexity or tight budget — single focused builder avoids coordination tax.",
  },
  {
    maxDifficulty: 49,
    topology: "builder_critic",
    workers: 2,
    reason: "Moderate complexity — single builder paired with independent probe critic.",
  },
  {
    maxDifficulty: 71,
    topology: "divergent_tournament",
    workers: 3,
    reason: "High difficulty — 3 orthogonally seeded parallel tournament attempts.",
  },
  {
    maxDifficulty: 87,
    topology: "blackboard_swarm",
    workers: 4,
    reason: "Deep cross-module coupling — shared-blackboard team with live dead-end sharing.",
  },
  {
    maxDifficulty: 100,
    topology: "wave_campaign",
    workers: 4,
    reason: "Repository-scale architectural shift — decomposed multi-PR SWE-EVO wave campaign.",
  },
];

function pickTopologyTier(
  difficultyScore: number,
  budgetUsd: number,
): Omit<TopologyDecision, "schema" | "difficultyScore"> {
  const safeBudget = clamp(budgetUsd, 0, Number.MAX_SAFE_INTEGER, 0);
  const tier = (safeBudget < 1.5
    ? TOPOLOGY_TIERS[0]
    : TOPOLOGY_TIERS.find((t) => difficultyScore <= t.maxDifficulty)) ?? {
    topology: "wave_campaign" as const,
    workers: 4,
    reason: "Repository-scale architectural shift — decomposed multi-PR SWE-EVO wave campaign.",
  };
  return {
    topology: tier.topology,
    workers: tier.workers,
    reason: tier.reason,
    strategySeeds: STRATEGY_SEEDS.slice(0, tier.workers),
  };
}

/** Selects the minimum effective collaboration topology to avoid over-collaboration tax. */
export function selectExecutionTopology(signals: TopologySignals): TopologyDecision {
  const safeFiles = clamp(signals.estimatedFiles, 0, 100, 1);
  const safeCoupling = clamp(signals.astCouplingDegree, 0, 100, 0);
  const safeAmbiguity = clamp(signals.ambiguityScore, 0, 1, 1);
  const safePassRate = clamp(signals.ledgerPriorPassRate, 0, 1, 0);
  const fileTerm = clamp(safeFiles * 5, 0, 30);
  const couplingTerm = clamp(safeCoupling * 3, 0, 25);
  const ambigTerm = clamp(Math.round(safeAmbiguity * 25), 0, 25);
  const failPriorTerm = clamp(Math.round((1 - safePassRate) * 20), 0, 20);
  const difficultyScore = clamp(fileTerm + couplingTerm + ambigTerm + failPriorTerm, 0, 100);
  return {
    schema: "topology-1",
    difficultyScore,
    ...pickTopologyTier(difficultyScore, signals.budgetUsd),
  };
}

function stripCommentsAndDiffHeaders(text: string): string {
  const body = text
    .split(/\r?\n/)
    .filter(
      (line) => !/^(?:diff --git |index [0-9a-f]+\.\.[0-9a-f]+|--- |\+\+\+ |@@ .* @@)/.test(line),
    )
    .map((line) => line.replace(/^[+-]/, ""))
    .join("\n");
  return body
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\/\/[^\n]*/g, " ")
    .replace(/(^|\s)#[^\n]*/g, "$1 ");
}

function tokenShingles(text: string): Set<string> {
  const tokens = stripCommentsAndDiffHeaders(text)
    .split(/[^a-zA-Z0-9_]+/)
    .filter((t) => t.length >= 2);
  const out = new Set<string>();
  for (let i = 0; i < tokens.length; i++) {
    out.add(tokens[i] ?? "");
    if (i + 1 < tokens.length) out.add(`${tokens[i]}:${tokens[i + 1]}`);
  }
  return out;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter += 1;
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : Math.round((inter / union) * 1000) / 1000;
}

/**
 * Measures pairwise homogenization across parallel attempts (`threshold` default `0.85`).
 * Emits orthogonal re-seed directives for redundant clone attempts.
 */
export function measureAttemptHomogenization(
  attempts: readonly AttemptArtifact[],
  threshold = 0.85,
): HomogenizationReport {
  const safeThreshold = clamp(threshold, 0.05, 1, 0.85);
  const shingles = attempts.map((a) => tokenShingles(a.diffText));
  const redundantPairs: HomogenizationPair[] = [];
  let maxSimilarity = 0;

  for (let i = 0; i < attempts.length; i++) {
    for (let j = i + 1; j < attempts.length; j++) {
      const a = attempts[i];
      const b = attempts[j];
      const sa = shingles[i];
      const sb = shingles[j];
      if (!a || !b || !sa || !sb) continue;
      const sim = jaccard(sa, sb);
      if (sim > maxSimilarity) maxSimilarity = sim;
      if (sim >= safeThreshold) {
        redundantPairs.push({ a: a.attemptId, b: b.attemptId, jaccardSimilarity: sim });
      }
    }
  }

  const reseedDirectives = redundantPairs.map(
    (p, idx) =>
      `Abort/re-seed ${p.b} (Jaccard ${p.jaccardSimilarity} vs ${p.a}) with orthogonal strategy '${STRATEGY_SEEDS[(idx + 1) % STRATEGY_SEEDS.length]}'.`,
  );

  return {
    schema: "homogenization-1",
    homogenized: redundantPairs.length > 0,
    maxSimilarity,
    redundantPairs,
    reseedDirectives,
  };
}
