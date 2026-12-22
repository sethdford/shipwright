/**
 * Equivalence-Proved Algorithmic Evolution (AlphaEvolve / FrontierOR, arXiv:2611.26171).
 *
 * Pure F1 domain module — verifies exact behavioral equivalence (including error-vs-value
 * parity) before considering any performance candidate, hard-vetoing non-equivalent variants,
 * and selecting the Pareto-optimal provably-equivalent winner.
 */

export interface EquivalenceCounterexample<TInput> {
  readonly index: number;
  readonly input: TInput;
  readonly expected: string;
  readonly actual: string;
}

export interface BehavioralEquivalenceReport<TInput> {
  readonly equivalent: boolean;
  readonly checkedCount: number;
  readonly firstCounterexample?: EquivalenceCounterexample<TInput>;
}

export interface AlgorithmBenchmarkStats {
  readonly latencyMs: number;
  readonly memoryKb: number;
}

export interface AlgorithmCandidateInput {
  readonly id: string;
  readonly label: string;
  readonly equivalent: boolean;
  readonly checkedCases: number;
  readonly latencyMs: number;
  readonly memoryKb: number;
  readonly maxAcceptableMemoryIncreasePct?: number;
}

export interface AlgorithmCandidateEvaluation {
  readonly id: string;
  readonly label: string;
  readonly eligible: boolean;
  readonly vetoReason?: "equivalence_failed" | "invalid_benchmark" | "memory_regression";
  readonly speedupRatio: number;
  readonly memoryDeltaPct: number;
  readonly paretoScore: number;
}

export interface AlgorithmSelectionReport {
  readonly schema: 1;
  readonly winnerId: string | null;
  readonly baselineKept: boolean;
  readonly evaluatedCount: number;
  readonly eligibleCount: number;
  readonly evaluations: readonly AlgorithmCandidateEvaluation[];
}

function stableEncode(value: unknown): string {
  if (value === undefined) return "undefined";
  if (typeof value === "number" && Number.isNaN(value)) return "NaN";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableEncode).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  const fields = entries.map(([k, v]) => `${JSON.stringify(k)}:${stableEncode(v)}`).join(",");
  return `{${fields}}`;
}

function captureOutcome<TInput, TOutput>(
  fn: (input: TInput) => TOutput,
  input: TInput,
):
  | { readonly kind: "ok"; readonly encoded: string }
  | { readonly kind: "err"; readonly encoded: string } {
  try {
    return { kind: "ok", encoded: `ok:${stableEncode(fn(input))}` };
  } catch (err) {
    const name = err instanceof Error ? err.name : typeof err;
    return { kind: "err", encoded: `err:${name}` };
  }
}

/**
 * Differentially verifies exact behavioral equivalence over all test cases,
 * enforcing value equality as well as throw-vs-return parity.
 */
export function verifyBehavioralEquivalence<TInput, TOutput>(
  baselineFn: (input: TInput) => TOutput,
  candidateFn: (input: TInput) => TOutput,
  testCases: readonly TInput[],
): BehavioralEquivalenceReport<TInput> {
  if (testCases.length === 0) {
    return { equivalent: false, checkedCount: 0 };
  }
  for (let i = 0; i < testCases.length; i += 1) {
    const input = testCases[i] as TInput;
    const expected = captureOutcome(baselineFn, input);
    const actual = captureOutcome(candidateFn, input);
    if (expected.kind !== actual.kind || expected.encoded !== actual.encoded) {
      return {
        equivalent: false,
        checkedCount: i + 1,
        firstCounterexample: {
          index: i,
          input,
          expected: expected.encoded,
          actual: actual.encoded,
        },
      };
    }
  }
  return { equivalent: true, checkedCount: testCases.length };
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function vetoResult(
  candidate: AlgorithmCandidateInput,
  vetoReason: "equivalence_failed" | "invalid_benchmark" | "memory_regression",
  speedupRatio = 0,
  memoryDeltaPct = 0,
): AlgorithmCandidateEvaluation {
  return {
    id: candidate.id,
    label: candidate.label,
    eligible: false,
    vetoReason,
    speedupRatio,
    memoryDeltaPct,
    paretoScore: 0,
  };
}

/**
 * Evaluates a candidate algorithm against baseline latency/memory, hard-vetoing
 * any candidate whose behavioral equivalence proof did not pass.
 */
export function evaluateAlgorithmCandidate(
  candidate: AlgorithmCandidateInput,
  baseline: AlgorithmBenchmarkStats,
): AlgorithmCandidateEvaluation {
  if (!candidate.equivalent || candidate.checkedCases <= 0) {
    return vetoResult(candidate, "equivalence_failed");
  }
  const validLatency =
    Number.isFinite(candidate.latencyMs) &&
    candidate.latencyMs > 0 &&
    Number.isFinite(baseline.latencyMs) &&
    baseline.latencyMs > 0;
  if (!validLatency) return vetoResult(candidate, "invalid_benchmark");

  const speedupRatio = round3(baseline.latencyMs / candidate.latencyMs);
  const baseMem = Math.max(1, baseline.memoryKb);
  const memoryDeltaPct = round3(((candidate.memoryKb - baseMem) / baseMem) * 100);
  if (memoryDeltaPct > (candidate.maxAcceptableMemoryIncreasePct ?? 25)) {
    return vetoResult(candidate, "memory_regression", speedupRatio, memoryDeltaPct);
  }
  const memoryBonus = Math.max(-0.5, Math.min(0.5, -memoryDeltaPct / 100));
  const paretoScore = round3(speedupRatio * (1 + memoryBonus * 0.25));
  return {
    id: candidate.id,
    label: candidate.label,
    eligible: true,
    speedupRatio,
    memoryDeltaPct,
    paretoScore,
  };
}

/**
 * Selects the Pareto-optimal provably-equivalent candidate that beats baseline (speedup > 1.05x).
 * Keeps baseline if no candidate passes equivalence and beats baseline.
 */
export function selectBestEquivalentCandidate(
  candidates: readonly AlgorithmCandidateInput[],
  baseline: AlgorithmBenchmarkStats,
  minSpeedupRatio = 1.05,
): AlgorithmSelectionReport {
  const evaluations = candidates
    .map((c) => evaluateAlgorithmCandidate(c, baseline))
    .sort((a, b) => Number(b.eligible) - Number(a.eligible) || b.paretoScore - a.paretoScore);
  const eligible = evaluations.filter((e) => e.eligible && e.speedupRatio >= minSpeedupRatio);
  const winner = eligible[0] ?? null;
  return {
    schema: 1,
    winnerId: winner?.id ?? null,
    baselineKept: winner === null,
    evaluatedCount: evaluations.length,
    eligibleCount: eligible.length,
    evaluations,
  };
}
