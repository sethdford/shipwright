/**
 * Shipwright v9.0 Pillar 2 (`HarnessTax`, UC Berkeley, Dec 3, 2026):
 * Per-Run Agent Harness Overhead Profiler & Paired-Ratchet Auto-Pruner (F1 pure domain).
 *
 * Quantifies why the same foundation model costs 2x–5x more across harnesses at identical pass
 * rates: prompt-cache misses, redundant file re-reads, bloated tool outputs, and dead retry churn.
 */

export interface HarnessTurnSample {
  readonly turn: number;
  readonly stage: string;
  readonly tool: string;
  readonly targetPath?: string;
  readonly promptTokens: number;
  readonly cachedPromptTokens: number;
  readonly completionTokens: number;
  readonly toolOutputTokens: number;
  readonly costUsd: number;
  readonly deadRetry?: boolean;
}

export interface HarnessTaxBreakdown {
  readonly schema: 1;
  readonly runId: string;
  readonly totalTurns: number;
  readonly totalCostUsd: number;
  readonly totalPromptTokens: number;
  readonly cachedPromptTokens: number;
  readonly promptCacheHitRate: number; // 0..1
  readonly redundantReadCount: number;
  readonly redundantReadPct: number; // 0..100
  readonly deadRetryTurns: number;
  readonly toolBloatTurns: number;
  readonly cacheMissTaxUsd: number;
  readonly redundantReadTaxUsd: number;
  readonly deadRetryTaxUsd: number;
  readonly toolBloatTaxUsd: number;
  readonly totalTaxUsd: number;
  readonly effectiveCostMultiplier: number;
  readonly grade: "LEAN" | "MODERATE_TAX" | "HIGH_TAX";
}

export interface HarnessPruneAction {
  readonly id: string;
  readonly category: "prompt_cache" | "read_dedupe" | "tool_truncation" | "retry_cap";
  readonly estimatedSavingsUsd: number;
  readonly estimatedSavingsPct: number;
  readonly recommendation: string;
}

export interface HarnessPrunePlan {
  readonly schema: 1;
  readonly report: HarnessTaxBreakdown;
  readonly actions: readonly HarnessPruneAction[];
  readonly projectedMultiplierAfterPrune: number;
}

const TOOL_BLOAT_TOKEN_THRESHOLD = 4000;

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function toolBloatTax(t: HarnessTurnSample): number {
  if (t.toolOutputTokens <= TOOL_BLOAT_TOKEN_THRESHOLD) return 0;
  const excess = t.toolOutputTokens - TOOL_BLOAT_TOKEN_THRESHOLD;
  return t.costUsd * Math.min(0.6, excess / Math.max(1, t.promptTokens + t.toolOutputTokens));
}

function accumulateTurnWaste(turns: readonly HarnessTurnSample[]) {
  const seenReads = new Set<string>();
  const s = {
    totalCostUsd: 0,
    totalPromptTokens: 0,
    cachedPromptTokens: 0,
    readTurns: 0,
    redundantReadCount: 0,
    redundantReadTaxUsd: 0,
    deadRetryTurns: 0,
    deadRetryTaxUsd: 0,
    toolBloatTurns: 0,
    toolBloatTaxUsd: 0,
  };
  for (const t of turns) {
    s.totalCostUsd += t.costUsd;
    s.totalPromptTokens += t.promptTokens;
    s.cachedPromptTokens += Math.min(t.promptTokens, t.cachedPromptTokens);
    if (t.tool === "read" && t.targetPath) {
      s.readTurns++;
      if (seenReads.has(t.targetPath)) {
        s.redundantReadCount++;
        s.redundantReadTaxUsd += t.costUsd * 0.65;
      } else seenReads.add(t.targetPath);
    }
    if (t.deadRetry) {
      s.deadRetryTurns++;
      s.deadRetryTaxUsd += t.costUsd;
    }
    const bloat = toolBloatTax(t);
    if (bloat > 0) {
      s.toolBloatTurns++;
      s.toolBloatTaxUsd += bloat;
    }
  }
  return s;
}

function gradeFor(multiplier: number) {
  if (multiplier <= 1.25) return "LEAN";
  if (multiplier <= 2.0) return "MODERATE_TAX";
  return "HIGH_TAX";
}

/** Computes per-run HarnessTax breakdown across prompt cache, duplicate reads, retries, and tool bloat. */
export function auditHarnessTax(
  runId: string,
  turns: readonly HarnessTurnSample[],
): HarnessTaxBreakdown {
  const a = accumulateTurnWaste(turns);
  const hitRate = a.totalPromptTokens > 0 ? a.cachedPromptTokens / a.totalPromptTokens : 1;
  const cacheMissTaxUsd = a.totalCostUsd * Math.max(0, 0.8 - hitRate) * 0.5;
  const rawTax = cacheMissTaxUsd + a.redundantReadTaxUsd + a.deadRetryTaxUsd + a.toolBloatTaxUsd;
  const totalTaxUsd = Math.min(a.totalCostUsd * 0.85, rawTax);
  const netProductiveUsd = Math.max(0.0001, a.totalCostUsd - totalTaxUsd);
  const multiplier = a.totalCostUsd > 0 ? round2(a.totalCostUsd / netProductiveUsd) : 1;
  const grade = gradeFor(multiplier);
  return {
    schema: 1,
    runId,
    totalTurns: turns.length,
    totalCostUsd: round4(a.totalCostUsd),
    totalPromptTokens: a.totalPromptTokens,
    cachedPromptTokens: a.cachedPromptTokens,
    promptCacheHitRate: round4(hitRate),
    redundantReadCount: a.redundantReadCount,
    redundantReadPct: a.readTurns > 0 ? round2((a.redundantReadCount / a.readTurns) * 100) : 0,
    deadRetryTurns: a.deadRetryTurns,
    toolBloatTurns: a.toolBloatTurns,
    cacheMissTaxUsd: round4(cacheMissTaxUsd),
    redundantReadTaxUsd: round4(a.redundantReadTaxUsd),
    deadRetryTaxUsd: round4(a.deadRetryTaxUsd),
    toolBloatTaxUsd: round4(a.toolBloatTaxUsd),
    totalTaxUsd: round4(totalTaxUsd),
    effectiveCostMultiplier: multiplier,
    grade,
  };
}

function buildPruneCandidates(
  r: HarnessTaxBreakdown,
): ReadonlyArray<readonly [string, HarnessPruneAction["category"], number, string]> {
  return [
    [
      "PRUNE_CACHE_PREFIX",
      "prompt_cache",
      r.cacheMissTaxUsd,
      `Pin static system/repo prefix (cache hit ${(r.promptCacheHitRate * 100).toFixed(1)}% < 80%)`,
    ],
    [
      "PRUNE_READ_DEDUPE",
      "read_dedupe",
      r.redundantReadTaxUsd,
      `Serve ${r.redundantReadCount} repeated read(s) from RepoModel cache`,
    ],
    [
      "PRUNE_RETRY_CAP",
      "retry_cap",
      r.deadRetryTaxUsd,
      `Enable PASAC safe-exit cap to eliminate ${r.deadRetryTurns} dead retry turn(s)`,
    ],
    [
      "PRUNE_TOOL_OUTPUT",
      "tool_truncation",
      r.toolBloatTaxUsd,
      `Cap stdout/grep output at ${TOOL_BLOAT_TOKEN_THRESHOLD} tokens on ${r.toolBloatTurns} turn(s)`,
    ],
  ];
}

/** Generates ranked harness pruning actions targeting 2x–5x overhead reduction without accuracy loss. */
export function recommendHarnessPrunes(report: HarnessTaxBreakdown): HarnessPrunePlan {
  const tot = report.totalCostUsd;
  const actions: HarnessPruneAction[] = buildPruneCandidates(report)
    .filter(([, , usd]) => usd > 0)
    .map(([id, category, usd, recommendation]) => ({
      id,
      category,
      estimatedSavingsUsd: usd,
      estimatedSavingsPct: tot > 0 ? round2((usd / tot) * 100) : 0,
      recommendation,
    }))
    .sort((a, b) => b.estimatedSavingsUsd - a.estimatedSavingsUsd);
  const productive = Math.max(0.0001, tot - report.totalTaxUsd);
  const projected = tot > 0 ? round2((productive + report.totalTaxUsd * 0.2) / productive) : 1;
  return { schema: 1, report, actions, projectedMultiplierAfterPrune: projected };
}
