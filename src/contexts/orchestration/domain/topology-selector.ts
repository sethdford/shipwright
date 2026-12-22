/**
 * Pillar 4b (v12.0, ADR-0037): Difficulty-Aware Topology Selector & Anti-Homogenization Router.
 *
 * Grounded in:
 *  - arXiv:2609.13890 (Nov 2026) — "Learning How Much to Collaborate: Difficulty-Aware Topology Selection"
 *  - arXiv:2610.09824 (Oct 2026) — "Homogenization in Multi-Agent Systems"
 *
 * Red-team hardened pure F1:
 *  - Compares added (`+`) lines on unified diffs so shared context lines don't inflate similarity.
 *  - String-aware comment stripper preserves URLs (`https://`) while stripping `//`, `/* *\/`, `#`.
 *  - Retains comparison/boolean operators (`===`, `!==`, `<=`, `>=`, `<`, `>`, `&&`, `||`) and
 *    alpha-normalizes non-keyword identifiers so inverted logic (`<` vs `>`) stays distinct while
 *    variable-renamed clones (`retries` -> `attempts`) are STILL caught.
 *  - Deduplicates re-seed directives per attempt and avoids reassigning an attempt's own strategy.
 */

export type ExecutionTopology =
  "single" | "builder_critic" | "divergent_tournament" | "blackboard_swarm" | "wave_campaign";

export interface TopologySignals {
  readonly estimatedFiles: number;
  readonly astCouplingDegree: number;
  readonly ambiguityScore: number;
  readonly ledgerPriorPassRate: number;
  readonly budgetUsd: number;
}

export interface TopologyDecision {
  readonly schema: "topology-1";
  readonly topology: ExecutionTopology;
  readonly workers: number;
  readonly difficultyScore: number;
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

const RESERVED_KEYWORDS = new Set(
  "if else for while return throw new const let var function async await export import switch case try catch finally true false null undefined Math Number String Array Object Error RangeError TypeError".split(
    " ",
  ),
);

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

function extractAddedPayload(text: string): string {
  const lines = text.split(/\r?\n/);
  const isUnified = lines.some((l) => l.startsWith("+++ ") || l.startsWith("@@ "));
  if (!isUnified) return text;
  return lines
    .filter((l) => l.startsWith("+") && !l.startsWith("+++"))
    .map((l) => l.slice(1))
    .join("\n");
}

/** The position after the string that starts at `start`. */
function endOfString(code: string, start: number): number {
  let i = start + 1;
  while (i < code.length && code[i] !== code[start]) i += code[i] === "\\" ? 2 : 1;
  return i + 1;
}

/** The position after the comment that starts at `start`, or `start` when none does. */
function endOfComment(code: string, start: number): number {
  const until = (mark: string, extra: number) => {
    const at = code.indexOf(mark, start + extra);
    return at === -1 ? code.length : at + extra;
  };
  if (code[start] === "#" || code.startsWith("//", start)) return until("\n", 0);
  return code.startsWith("/*", start) ? until("*/", 2) : start;
}

function stripCommentsStringAware(code: string): string {
  let out = "";
  let i = 0;
  while (i < code.length) {
    const ch = code[i] ?? "";
    const afterComment = endOfComment(code, i);
    if (ch === "'" || ch === '"' || ch === "`") {
      const j = endOfString(code, i);
      out += code.slice(i, j);
      i = j;
    } else if (afterComment > i) {
      out += " ";
      i = afterComment;
    } else {
      out += ch;
      i += 1;
    }
  }
  return out;
}

function tokenShingles(text: string): Set<string> {
  const cleaned = stripCommentsStringAware(extractAddedPayload(text));
  const rawTokens = cleaned.match(/(?:===|!==|<=|>=|&&|\|\||[<>!=]=?|[a-zA-Z_]\w*|\d+)/g) ?? [];
  const varMap = new Map<string, string>();
  const tokens = rawTokens.map((tok) => {
    if (!/^[a-zA-Z_]/.test(tok) || RESERVED_KEYWORDS.has(tok)) return tok;
    const prev = varMap.get(tok);
    if (prev) return prev;
    const alias = `$v${varMap.size}`;
    varMap.set(tok, alias);
    return alias;
  });
  const out = new Set<string>();
  for (let i = 0; i < tokens.length; i++) {
    out.add(tokens[i] ?? "");
    if (i + 1 < tokens.length) out.add(`${tokens[i]}:${tokens[i + 1]}`);
  }
  return out;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter += 1;
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : Math.round((inter / union) * 1000) / 1000;
}

function buildUniqueReseedDirectives(
  redundantPairs: readonly HomogenizationPair[],
  attempts: readonly AttemptArtifact[],
): readonly string[] {
  const strategyById = new Map(attempts.map((a) => [a.attemptId, a.strategy]));
  const seenTargets = new Set<string>();
  const directives: string[] = [];
  for (const p of redundantPairs) {
    if (seenTargets.has(p.b)) continue;
    seenTargets.add(p.b);
    const used = new Set([strategyById.get(p.a) ?? "", strategyById.get(p.b) ?? ""]);
    const seed =
      STRATEGY_SEEDS.find((s) => !used.has(s)) ??
      STRATEGY_SEEDS[directives.length % STRATEGY_SEEDS.length] ??
      "state-machine-guard";
    directives.push(
      `Abort/re-seed ${p.b} (Jaccard ${p.jaccardSimilarity} vs ${p.a}) with orthogonal strategy '${seed}'.`,
    );
  }
  return directives;
}

/**
 * Measures pairwise homogenization across parallel attempts (`threshold` default `0.85`).
 * Emits deduplicated orthogonal re-seed directives for redundant clone attempts.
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
  return {
    schema: "homogenization-1",
    homogenized: redundantPairs.length > 0,
    maxSimilarity,
    redundantPairs,
    reseedDirectives: buildUniqueReseedDirectives(redundantPairs, attempts),
  };
}
