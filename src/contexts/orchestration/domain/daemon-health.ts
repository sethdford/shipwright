export type ProgressVerdict = "healthy" | "slowing" | "stalled" | "stuck";
export type VitalsVerdict = "continue" | "warn" | "intervene" | "abort";

export interface ProgressSnapshot {
  readonly stage: string;
  readonly iteration: number;
  readonly diffLines: number;
  readonly filesChanged: number;
  readonly lastError: string;
  readonly ts: string;
}

export interface ProgressHistory {
  readonly snapshots: readonly ProgressSnapshot[];
  readonly noProgressCount: number;
  readonly repeatedErrorCount: number;
  readonly lastProgressAt: string;
}

export interface ProgressThresholds {
  readonly checksBeforeWarn: number;
  readonly checksBeforeKill: number;
}

export interface AutoScaleInput {
  readonly prevMax: number;
  readonly minWorkers: number;
  readonly maxWorkers: number;
  readonly cpuCores: number;
  readonly loadAvg1m: number;
  readonly availMemGb: number;
  readonly workerMemGb: number;
  readonly remainingBudgetUsd: number | null;
  readonly estCostPerJobUsd: number;
  readonly queueDepth: number;
  readonly activeCount: number;
  readonly avgVitalsHealth: number | null;
  readonly fleetMaxParallel: number | null;
  readonly adaptiveGradual: boolean;
  readonly targetParallelSuccessRatePct: number;
}

export interface RateLimitState {
  readonly consecutiveFailures: number;
  readonly backoffUntilSec: number;
}

export interface ConsecutiveFailureState {
  readonly cls: string | null;
  readonly count: number;
}

/** Maps a pipeline vitals verdict into a daemon progress verdict. */
export function mapVitalsVerdict(verdict: VitalsVerdict): ProgressVerdict {
  switch (verdict) {
    case "continue":
      return "healthy";
    case "warn":
      return "slowing";
    case "intervene":
      return "stalled";
    case "abort":
      return "stuck";
  }
}

function hasForwardProgress(prev: ProgressSnapshot, cur: ProgressSnapshot): boolean {
  return (
    (cur.stage !== prev.stage && cur.stage !== "unknown") ||
    cur.iteration > prev.iteration ||
    cur.diffLines > prev.diffLines ||
    cur.filesChanged > prev.filesChanged
  );
}

/** Compares a new progress snapshot against prior history and returns next history + verdict. */
export function assessProgress(
  prev: ProgressHistory | null,
  current: ProgressSnapshot,
  thresholds: ProgressThresholds,
): { readonly history: ProgressHistory; readonly verdict: ProgressVerdict } {
  if (!prev || prev.snapshots.length === 0) {
    return {
      history: {
        snapshots: [current],
        noProgressCount: 0,
        repeatedErrorCount: 0,
        lastProgressAt: current.ts,
      },
      verdict: "healthy",
    };
  }
  const last = prev.snapshots.at(-1) as ProgressSnapshot;
  const progressed = hasForwardProgress(last, current);
  let repeatedErrors = prev.repeatedErrorCount;
  if (current.lastError && current.lastError === last.lastError) repeatedErrors += 1;
  else if (current.lastError && current.lastError !== last.lastError) repeatedErrors = 0;

  const noProgressCount = progressed ? 0 : prev.noProgressCount + 1;
  if (progressed) repeatedErrors = 0;
  const history: ProgressHistory = {
    snapshots: [...prev.snapshots, current].slice(-10),
    noProgressCount,
    repeatedErrorCount: repeatedErrors,
    lastProgressAt: progressed ? current.ts : prev.lastProgressAt,
  };
  let verdict: ProgressVerdict = "healthy";
  if (repeatedErrors >= 3 || noProgressCount >= thresholds.checksBeforeKill) verdict = "stuck";
  else if (noProgressCount >= thresholds.checksBeforeWarn) verdict = "stalled";
  else if (noProgressCount >= 1) verdict = "slowing";
  return { history, verdict };
}

function cpuWorkerCap(cpuCores: number, loadAvg1m: number, minWorkers: number): number {
  const base = Math.max(1, Math.floor((cpuCores * 3) / 4));
  const loadRatio = cpuCores > 0 ? Math.round((loadAvg1m / cpuCores) * 100) : 0;
  if (loadRatio > 95) return minWorkers;
  if (loadRatio > 85) return Math.max(minWorkers, Math.floor(base / 2));
  if (loadRatio > 70) return Math.max(minWorkers, Math.floor((base * 3) / 4));
  return base;
}

function maxByBudgetFor(input: AutoScaleInput) {
  if (input.remainingBudgetUsd === null) return input.maxWorkers;
  if (input.remainingBudgetUsd > 0 && input.estCostPerJobUsd > 0)
    return Math.max(0, Math.round(input.remainingBudgetUsd / input.estCostPerJobUsd));
  return 0;
}

/** Pure auto-scale worker calculation combining CPU, memory, budget, queue depth, and vitals. */
export function computeAutoScale(input: AutoScaleInput): number {
  const maxByCpu = cpuWorkerCap(input.cpuCores, input.loadAvg1m, input.minWorkers);
  const maxByMem = Math.max(
    1,
    Math.floor(Math.max(1, input.availMemGb) / Math.max(1, input.workerMemGb)),
  );
  const maxByBudget = maxByBudgetFor(input);
  const maxByQueue = Math.max(1, input.queueDepth + input.activeCount);
  const maxByVitals =
    input.avgVitalsHealth !== null && input.avgVitalsHealth < 50
      ? Math.max(input.minWorkers, Math.floor((input.maxWorkers * input.avgVitalsHealth) / 100))
      : input.maxWorkers;
  let computed = Math.min(
    maxByCpu,
    maxByMem,
    maxByBudget,
    maxByQueue,
    maxByVitals,
    input.maxWorkers,
  );
  if (input.fleetMaxParallel !== null) computed = Math.min(computed, input.fleetMaxParallel);
  computed = Math.max(input.minWorkers, computed);

  if (!input.adaptiveGradual) return computed;
  if (computed > input.prevMax) {
    return input.targetParallelSuccessRatePct < 50 ? input.prevMax : input.prevMax + 1;
  }
  if (computed < input.prevMax) return Math.max(input.minWorkers, input.prevMax - 1);
  return computed;
}

/** Exponential backoff for GitHub rate-limit circuit breaker (30s..300s after 3 failures). */
export function nextRateLimitState(
  state: RateLimitState,
  succeeded: boolean,
  nowEpochSec: number,
): RateLimitState {
  if (succeeded) return { consecutiveFailures: 0, backoffUntilSec: 0 };
  const count = state.consecutiveFailures + 1;
  if (count < 3) return { consecutiveFailures: count, backoffUntilSec: state.backoffUntilSec };
  const shift = Math.min(4, count - 3);
  const backoff = Math.min(300, 30 * (1 << shift));
  return { consecutiveFailures: count, backoffUntilSec: nowEpochSec + backoff };
}

export const isRateLimited = (state: RateLimitState, nowEpochSec: number): boolean =>
  state.backoffUntilSec > nowEpochSec;

/** Tracks consecutive failures of the same failure class; pauses daemon at 3 in a row. */
export function trackConsecutiveFailure(
  state: ConsecutiveFailureState,
  cls: string | null,
): { readonly next: ConsecutiveFailureState; readonly shouldAutoPause: boolean } {
  if (cls === null) return { next: { cls: null, count: 0 }, shouldAutoPause: false };
  const count = state.cls === cls ? state.count + 1 : 1;
  return { next: { cls, count }, shouldAutoPause: count >= 3 };
}
