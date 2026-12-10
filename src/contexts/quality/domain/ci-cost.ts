/**
 * CI cost capture and runtime budget reservation/reconciliation (W2-12, ADR-0009 rule 12, #8600).
 * Unit of spend is one `claude -p` invocation: reserve before run, pass `--max-budget-usd`,
 * reconcile to actual spend after exit. Fails closed on unreadable ledgers or invalid numbers.
 * Pure domain (F1): no I/O.
 */

export interface CiUsage {
  readonly invocationId: string;
  readonly costUsd: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheCreationTokens: number;
  readonly durationMs: number;
  readonly model?: string;
}

export interface CostLedgerEntry {
  readonly invocationId: string;
  readonly runId: string;
  readonly atMs: number;
  readonly status: "reserved" | "final";
  readonly costUsd: number;
  readonly usage?: CiUsage;
  readonly policyVersion?: string;
}

export interface BudgetCaps {
  readonly runCapUsd: number;
  readonly weekCapUsd: number;
}

export interface BudgetReservation {
  readonly allowed: boolean;
  readonly reservedUsd: number;
  readonly remainingRunUsd: number;
  readonly remainingWeekUsd: number;
  readonly reason: string;
}

/** ADR-0009 rule 12 / W2-12 hard caps. Adaptation may only tighten these. */
export const DEFAULT_EVAL_CAPS: BudgetCaps = {
  runCapUsd: 25,
  weekCapUsd: 100,
};

const DAY_MS = 86_400_000;

/** Epoch ms of Monday 00:00:00.000 UTC for the ISO week containing `nowMs`. */
export function isoWeekStartMs(nowMs: number): number {
  const d = new Date(nowMs);
  const utcDay = d.getUTCDay();
  const daysSinceMonday = (utcDay + 6) % 7;
  const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  return midnight - daysSinceMonday * DAY_MS;
}

const validMoney = (n: number): boolean => Number.isFinite(n) && n >= 0;

/**
 * Deduplicates ledger entries by `invocationId`, keeping the latest entry per invocation
 * (`final` supersedes `reserved`, returning unused reservation back to the pool).
 */
export function effectiveEntries(entries: readonly CostLedgerEntry[]): CostLedgerEntry[] {
  const byId = new Map<string, CostLedgerEntry>();
  for (const entry of entries) {
    const prev = byId.get(entry.invocationId);
    if (
      !prev ||
      entry.atMs >= prev.atMs ||
      (prev.status === "reserved" && entry.status === "final")
    ) {
      byId.set(entry.invocationId, entry);
    }
  }
  return [...byId.values()];
}

export function sumRunSpend(entries: readonly CostLedgerEntry[], runId: string): number {
  return effectiveEntries(entries)
    .filter((e) => e.runId === runId)
    .reduce((sum, e) => sum + e.costUsd, 0);
}

export function sumWeekSpend(entries: readonly CostLedgerEntry[], nowMs: number): number {
  const weekStart = isoWeekStartMs(nowMs);
  return effectiveEntries(entries)
    .filter((e) => e.atMs >= weekStart && e.atMs <= nowMs)
    .reduce((sum, e) => sum + e.costUsd, 0);
}

function denied(reason: string, remRun = 0, remWeek = 0): BudgetReservation {
  return {
    allowed: false,
    reservedUsd: 0,
    remainingRunUsd: Math.max(0, remRun),
    remainingWeekUsd: Math.max(0, remWeek),
    reason,
  };
}

/**
 * Computes the maximum budget an invocation may reserve (`min(runCap - runSum, weekCap - weekSum)`),
 * capped optionally by `perInvocationCapUsd`. Fails closed if the ledger is unreadable or any cap/entry is invalid.
 */
export function reserveInvocationBudget(
  entries: readonly CostLedgerEntry[],
  readable: boolean,
  runId: string,
  nowMs: number,
  caps: BudgetCaps = DEFAULT_EVAL_CAPS,
  perInvocationCapUsd?: number,
): BudgetReservation {
  if (!readable) return denied("cost ledger unreadable (fail closed)");
  if (!validMoney(caps.runCapUsd) || !validMoney(caps.weekCapUsd)) {
    return denied("invalid budget caps");
  }
  if (entries.some((e) => !validMoney(e.costUsd))) {
    return denied("cost ledger contains invalid costUsd");
  }
  const remRun = caps.runCapUsd - sumRunSpend(entries, runId);
  const remWeek = caps.weekCapUsd - sumWeekSpend(entries, nowMs);
  const available = Math.min(remRun, remWeek);
  if (available <= 0) {
    const which = remRun <= remWeek ? "run cap" : "ISO week cap";
    return denied(`${which} exhausted`, remRun, remWeek);
  }
  const reservedUsd =
    perInvocationCapUsd !== undefined && validMoney(perInvocationCapUsd) && perInvocationCapUsd > 0
      ? Math.min(available, perInvocationCapUsd)
      : available;
  return {
    allowed: true,
    reservedUsd: Number(reservedUsd.toFixed(6)),
    remainingRunUsd: remRun,
    remainingWeekUsd: remWeek,
    reason: `reserved $${reservedUsd.toFixed(2)}`,
  };
}

export function makeReservedEntry(
  invocationId: string,
  runId: string,
  reservedUsd: number,
  atMs: number,
  policyVersion?: string,
): CostLedgerEntry {
  return {
    invocationId,
    runId,
    atMs,
    status: "reserved",
    costUsd: reservedUsd,
    ...(policyVersion ? { policyVersion } : {}),
  };
}

/**
 * Reconciles a reserved entry with actual measured usage.
 * Fail-closed (W2-12): if actual usage is missing or has an invalid cost, the reservation stays in place.
 */
export function reconcileCostEntry(
  reserved: CostLedgerEntry,
  actual: CiUsage | null,
  atMs: number,
): CostLedgerEntry {
  if (!actual || !validMoney(actual.costUsd)) {
    return { ...reserved, atMs };
  }
  return {
    invocationId: reserved.invocationId,
    runId: reserved.runId,
    atMs,
    status: "final",
    costUsd: actual.costUsd,
    usage: actual,
    ...(reserved.policyVersion ? { policyVersion: reserved.policyVersion } : {}),
  };
}
