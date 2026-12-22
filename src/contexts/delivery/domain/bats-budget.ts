import type { Effort } from "../../../shared/kernel/ports";

/**
 * Pure F1 Budget-Aware Test-Time Scaling (BATS) calculator.
 * Computes dynamic per-iteration turn/USD/effort allocations and injects live remaining budget
 * into the agent's prompt so the model adapts verification depth instead of stopping blind.
 */

export type BatsUrgency = "ample" | "tight" | "critical";

export interface BatsBudgetSnapshot {
  readonly iteration: number;
  readonly maxIterations: number;
  readonly spentUsd: number;
  readonly budgetLimitUsd: number | null;
  readonly elapsedMs: number;
  readonly maxWallClockMs: number | null;
  readonly defaultMaxTurns?: number;
  readonly preferredEffort?: Effort;
}

export interface BatsAllocation {
  readonly maxTurns: number;
  readonly maxBudgetUsd: number;
  readonly effort: Effort;
  readonly urgency: BatsUrgency;
  readonly remainingIterations: number;
  readonly remainingUsd: number | null;
  readonly remainingMinutes: number | null;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function computeUrgency(
  remIters: number,
  maxIters: number,
  remUsd: number | null,
  limitUsd: number | null,
  remMs: number | null,
  maxMs: number | null,
): BatsUrgency {
  const iterFrac = maxIters > 0 ? remIters / maxIters : 1;
  const usdFrac = remUsd !== null && limitUsd && limitUsd > 0 ? remUsd / limitUsd : 1;
  const timeFrac = remMs !== null && maxMs && maxMs > 0 ? remMs / maxMs : 1;
  const worst = Math.min(iterFrac, usdFrac, timeFrac);
  if (remIters <= 1 || worst <= 0.2) return "critical";
  if (remIters <= 2 || worst <= 0.4) return "tight";
  return "ample";
}

function maxTurnsFor(urgency: BatsUrgency, baseTurns: number) {
  if (urgency === "critical") return clamp(Math.round(baseTurns * 0.6), 10, 25);
  if (urgency === "tight") return clamp(Math.round(baseTurns * 0.8), 15, 30);
  return clamp(baseTurns, 15, 40);
}

/** Computes dynamic BATS turn, dollar, and effort budgets for the upcoming iteration. */
export function computeBatsAllocation(snap: BatsBudgetSnapshot): BatsAllocation {
  const remainingIterations = Math.max(1, snap.maxIterations - snap.iteration);
  const remainingUsd =
    snap.budgetLimitUsd !== null ? Math.max(0, snap.budgetLimitUsd - snap.spentUsd) : null;
  const remainingMs =
    snap.maxWallClockMs !== null ? Math.max(0, snap.maxWallClockMs - snap.elapsedMs) : null;
  const remainingMinutes = remainingMs !== null ? Math.ceil(remainingMs / 60_000) : null;
  const urgency = computeUrgency(
    remainingIterations,
    snap.maxIterations,
    remainingUsd,
    snap.budgetLimitUsd,
    remainingMs,
    snap.maxWallClockMs,
  );
  const baseTurns = snap.defaultMaxTurns ?? 30;
  const maxTurns = maxTurnsFor(urgency, baseTurns);
  const perIterUsd =
    remainingUsd !== null ? clamp(remainingUsd / Math.min(remainingIterations, 3), 0.5, 5) : 5;
  const maxBudgetUsd = Math.round(perIterUsd * 100) / 100;
  const effort: Effort = snap.preferredEffort ?? (urgency === "critical" ? "medium" : "high");
  return {
    maxTurns,
    maxBudgetUsd,
    effort,
    urgency,
    remainingIterations,
    remainingUsd,
    remainingMinutes,
  };
}

function guidanceFor(alloc: BatsAllocation) {
  if (alloc.urgency === "critical")
    return "Budget is critical: finish minimal high-confidence edits, run targeted tests immediately, and emit LOOP_COMPLETE.";
  if (alloc.urgency === "tight")
    return "Budget is tightening: avoid broad exploration, focus on failing checks, and converge cleanly.";
  return "Budget is ample: verify assumptions carefully with targeted tests before emitting LOOP_COMPLETE.";
}

/** Renders a concise real-time budget status block injected into the builder prompt. */
export function renderBatsBudgetBlock(snap: BatsBudgetSnapshot, alloc: BatsAllocation): string {
  const parts = [
    `iterations_left=${alloc.remainingIterations}/${snap.maxIterations}`,
    `turn_cap=${alloc.maxTurns}`,
    `effort=${alloc.effort}`,
    `urgency=${alloc.urgency}`,
  ];
  if (alloc.remainingUsd !== null) {
    parts.push(
      `budget_left=$${alloc.remainingUsd.toFixed(2)} (iter_cap=$${alloc.maxBudgetUsd.toFixed(2)})`,
    );
  }
  if (alloc.remainingMinutes !== null) {
    parts.push(`wall_clock_left=${alloc.remainingMinutes}m`);
  }
  const guidance = guidanceFor(alloc);
  return [`Status: ${parts.join(" | ")}`, guidance].join("\n");
}
