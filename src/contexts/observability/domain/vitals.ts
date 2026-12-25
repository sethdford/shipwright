export interface ProgressSnapshotEntry {
  readonly stage?: string;
  readonly iteration?: number;
  readonly diff_lines?: number;
  readonly files_changed?: number;
  readonly last_error?: string;
  readonly ts?: string;
}

export interface ProgressRecord {
  readonly snapshots: readonly ProgressSnapshotEntry[];
  readonly no_progress_count: number;
}

export interface BudgetConfigRecord {
  readonly enabled: boolean;
  readonly dailyBudgetUsd: number;
}

export type VitalsVerdict = "continue" | "warn" | "intervene" | "abort";
export type BudgetTrajectory = "ok" | "warn" | "stop";

export interface VitalsWeights {
  readonly momentum: number;
  readonly convergence: number;
  readonly budget: number;
  readonly errorMaturity: number;
}

export const DEFAULT_VITALS_WEIGHTS: VitalsWeights = {
  momentum: 35,
  convergence: 30,
  budget: 20,
  errorMaturity: 15,
};

export interface ParsedPipelineState {
  readonly stage: string;
  readonly iteration: number;
  readonly elapsed: string;
  readonly issue: string;
  readonly status: string;
  readonly runId: string;
}

export interface VitalsReport {
  readonly health_score: number;
  readonly verdict: VitalsVerdict;
  readonly recommended_action: string;
  readonly signals: {
    readonly momentum: number;
    readonly convergence: number;
    readonly budget: number;
    readonly error_maturity: number;
  };
  readonly pipeline: {
    readonly stage: string;
    readonly iteration: number;
    readonly elapsed: string;
    readonly issue: string;
    readonly status: string;
  };
  readonly budget: {
    readonly remaining: string;
    readonly today_spent: string;
  };
  readonly errors: {
    readonly total: number;
    readonly unique: number;
  };
  readonly prev_score: number | null;
  readonly ts: string;
}

export function resolveVitalsWeights(
  env: Readonly<Record<string, string | undefined>>,
): VitalsWeights {
  const num = (key: string, fallback: number): number => {
    const raw = env[key];
    if (!raw) return fallback;
    const n = Number.parseInt(raw, 10);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  };
  return {
    momentum: num("VITALS_WEIGHT_MOMENTUM", DEFAULT_VITALS_WEIGHTS.momentum),
    convergence: num("VITALS_WEIGHT_CONVERGENCE", DEFAULT_VITALS_WEIGHTS.convergence),
    budget: num("VITALS_WEIGHT_BUDGET", DEFAULT_VITALS_WEIGHTS.budget),
    errorMaturity: num("VITALS_WEIGHT_ERROR_MATURITY", DEFAULT_VITALS_WEIGHTS.errorMaturity),
  };
}

export function parseVitalsPipelineState(markdown: string | null): ParsedPipelineState {
  const field = (key: string): string => {
    const m = new RegExp(`^${key}: *(.*)$`, "m").exec(markdown ?? "");
    return m?.[1]?.trim().replaceAll('"', "") ?? "";
  };
  const iteration = /iteration (\d+)/.exec(field("stage_progress"))?.[1] ?? "0";
  return {
    stage: field("current_stage") || "unknown",
    iteration: Number.parseInt(iteration, 10),
    elapsed: field("elapsed") || "0s",
    issue: field("issue"),
    status: field("status") || "unknown",
    runId: field("run_id"),
  };
}

function clampScore(value: number): number {
  return Math.max(0, Math.min(100, Math.trunc(value)));
}

/** What the last step of the run brought, compared with the one before. */
export function computeMomentum(progress: ProgressRecord | null): number {
  const [last, prev] = (progress?.snapshots ?? []).slice(-2).reverse();
  if (!progress || !last) return 50;
  if (!prev) return last.stage && last.stage !== "intake" ? 60 : 50;
  let score = 50;
  if (last.stage !== prev.stage) score += 30;
  if ((last.iteration ?? 0) > (prev.iteration ?? 0)) score += 10;
  const grew = (last.diff_lines ?? 0) - (prev.diff_lines ?? 0);
  if (grew > 0) score += Math.min(20, Math.floor(grew / 50) * 5);
  if (last.last_error) score -= last.last_error === prev.last_error ? 30 : 10;
  return clampScore(score - progress.no_progress_count * 20);
}

/** By how many percent the snapshots with an error became fewer. Null when there is no trend. */
function errorReduction(progress: ProgressRecord): number | null {
  if (progress.snapshots.length < 2) return null;
  const mid = Math.floor(progress.snapshots.length / 2);
  const errorsIn = (from: number, to?: number) =>
    progress.snapshots.slice(from, to).filter((s) => Boolean(s.last_error)).length;
  const early = errorsIn(0, mid);
  return early > 0 ? Math.trunc(((early - errorsIn(mid)) * 100) / early) : null;
}

export function computeConvergence(totalErrors: number, progress: ProgressRecord | null): number {
  if (totalErrors <= 0) return 100;
  if (!progress) return 40;
  const last = progress.snapshots.slice(-2).map((s) => Boolean(s.last_error));
  // What failed before is mended: once may be luck, twice in a row is not.
  if (last.length === 2 && !last[1]) return last[0] ? 75 : 100;
  const reduction = errorReduction(progress);
  if (reduction !== null && reduction > 50) return 100;
  if (reduction !== null && reduction > 0) return 75;
  if (reduction === 0) return 40;
  return progress.no_progress_count >= 3 ? 10 : 40;
}

export function computeBudgetScore(
  budget: BudgetConfigRecord | null,
  todaySpentUsd: number,
): number {
  if (!budget?.enabled || budget.dailyBudgetUsd <= 0) return 100;
  const pct = Math.round(((budget.dailyBudgetUsd - todaySpentUsd) / budget.dailyBudgetUsd) * 100);
  return clampScore(pct);
}

export function computeErrorMaturity(totalErrors: number, uniqueErrors: number): number {
  if (totalErrors <= 0 || uniqueErrors <= 0) return 80;
  const ratioPct = Math.floor((uniqueErrors * 100) / totalErrors);
  if (ratioPct > 80) return 20;
  if (ratioPct > 40) return 50;
  return 60;
}

export function computeHealthScore(
  signals: VitalsReport["signals"],
  weights: VitalsWeights = DEFAULT_VITALS_WEIGHTS,
): number {
  const weighted =
    signals.momentum * weights.momentum +
    signals.convergence * weights.convergence +
    signals.budget * weights.budget +
    signals.error_maturity * weights.errorMaturity;
  return clampScore(Math.floor(weighted / 100));
}

function trajectoryFor(prevScore: number | null, currentScore: number) {
  if (prevScore === null) return "stable";
  if (currentScore > prevScore) return "improving";
  if (currentScore < prevScore) return "declining";
  return "stable";
}

export function computeHealthVerdict(
  currentScore: number,
  prevScore: number | null,
): VitalsVerdict {
  const trajectory = trajectoryFor(prevScore, currentScore);
  if (currentScore >= 70) return "continue";
  if (currentScore >= 50) return trajectory === "improving" ? "continue" : "warn";
  if (currentScore >= 30) return trajectory === "improving" ? "warn" : "intervene";
  return "abort";
}

export function recommendedActionFor(verdict: VitalsVerdict): string {
  switch (verdict) {
    case "continue":
      return "continue";
    case "warn":
      return "extend patience, monitor closely";
    case "intervene":
      return "prepare intervention, consider reducing scope";
    case "abort":
      return "abort pipeline, escalate to human";
  }
}

const REMAINING_STAGES: Readonly<Record<string, number>> = {
  intake: 11,
  plan: 10,
  design: 9,
  build: 8,
  test: 7,
  review: 6,
  compound_quality: 5,
  pr: 4,
  merge: 3,
  deploy: 2,
  validate: 1,
  monitor: 0,
};

export function computeBudgetTrajectory(
  budget: BudgetConfigRecord | null,
  todaySpentUsd: number,
  avgCostPerStage: number,
  currentStage: string,
): BudgetTrajectory {
  if (!budget?.enabled || budget.dailyBudgetUsd <= 0) return "ok";
  const remaining = budget.dailyBudgetUsd - todaySpentUsd;
  const avg = avgCostPerStage > 0 ? avgCostPerStage : 0.5;
  const stages = REMAINING_STAGES[currentStage] ?? 6;
  if (remaining < avg * 2) return "stop";
  if (remaining < avg * stages * 1.5) return "warn";
  return "ok";
}
