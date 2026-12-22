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
  readonly last_health_score?: number | null;
}

export interface BudgetConfigRecord {
  readonly enabled: boolean;
  readonly dailyBudgetUsd: number;
}

export type VitalsVerdict = "continue" | "warn" | "intervene" | "abort";
export type BudgetTrajectory = "ok" | "warn" | "stop";
export type VitalsOutputMode = "dashboard" | "json" | "score" | "verdict" | "budget";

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

export interface VitalsRequest {
  readonly issueNum: string;
  readonly stateFile: string | null;
  readonly artifactsDir: string | null;
  readonly mode: VitalsOutputMode;
}

export type ParseVitalsResult =
  | { readonly ok: true; readonly kind: "help" }
  | { readonly ok: true; readonly kind: "run"; readonly request: VitalsRequest }
  | { readonly ok: false; readonly error: string };

export interface ParsedPipelineState {
  readonly stage: string;
  readonly iteration: number;
  readonly elapsed: string;
  readonly issue: string;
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

function takeOpt(args: readonly string[], idx: number, flag: string): string | null {
  const value = args[idx + 1];
  if (value === undefined) return null;
  if (value === "" && flag === "") return null;
  return value;
}

export function parseVitalsArgs(args: readonly string[]): ParseVitalsResult {
  let issueNum = "";
  let stateFile: string | null = null;
  let artifactsDir: string | null = null;
  let mode: VitalsOutputMode = "dashboard";

  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg === "--help" || arg === "-h" || arg === "help") return { ok: true, kind: "help" };
    if (arg === "--json") mode = "json";
    else if (arg === "--score") mode = "score";
    else if (arg === "--verdict") mode = "verdict";
    else if (arg === "--budget") mode = "budget";
    else if (arg === "--issue" || arg === "-i") {
      const val = takeOpt(args, i, arg);
      if (val === null) return { ok: false, error: `${arg} requires a value` };
      issueNum = val;
      i++;
    } else if (arg === "--state") {
      const val = takeOpt(args, i, arg);
      if (val === null) return { ok: false, error: "--state requires a path" };
      stateFile = val;
      i++;
    } else if (arg === "--artifacts") {
      const val = takeOpt(args, i, arg);
      if (val === null) return { ok: false, error: "--artifacts requires a path" };
      artifactsDir = val;
      i++;
    } else {
      return { ok: false, error: `Unknown option: ${arg}` };
    }
  }
  return { ok: true, kind: "run", request: { issueNum, stateFile, artifactsDir, mode } };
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
  if (!markdown) return { stage: "unknown", iteration: 0, elapsed: "0s", issue: "" };
  const field = (key: string): string => {
    const m = new RegExp(`^${key}: *(.*)$`, "m").exec(markdown);
    return m?.[1]?.trim() ?? "";
  };
  const stage = field("current_stage") || "unknown";
  const progress = field("stage_progress");
  const iterMatch = /iteration (\d+)/.exec(progress);
  const iteration = iterMatch?.[1] ? Number.parseInt(iterMatch[1], 10) : 0;
  const elapsed = field("elapsed") || "0s";
  const issue = field("issue").replaceAll('"', "");
  return { stage, iteration, elapsed, issue };
}

function clampScore(value: number): number {
  return Math.max(0, Math.min(100, Math.trunc(value)));
}

export function computeMomentum(
  progress: ProgressRecord | null,
  currentStage: string,
  currentIteration: number,
  currentDiff: number,
): number {
  if (!progress) return 50;
  const snaps = progress.snapshots;
  if (snaps.length < 2) {
    if (snaps.length === 1) {
      const stage = snaps[0]?.stage ?? "";
      if (stage && stage !== "intake" && stage !== "unknown") return 60;
    }
    return 50;
  }
  const prev = snaps[snaps.length - 1];
  let score = 50;
  if (currentStage !== (prev?.stage ?? "unknown") && currentStage !== "unknown") score += 30;
  const iterDelta = currentIteration - (prev?.iteration ?? 0);
  if (iterDelta > 0) score += Math.min(30, iterDelta * 10);
  const diffDelta = currentDiff - (prev?.diff_lines ?? 0);
  if (diffDelta > 0) score += Math.min(20, Math.floor(diffDelta / 50) * 5);
  if (progress.no_progress_count > 0) score -= progress.no_progress_count * 20;
  return clampScore(score);
}

export function computeConvergence(totalErrors: number, progress: ProgressRecord | null): number {
  if (totalErrors <= 0) return 100;
  if (progress && progress.snapshots.length >= 2) {
    const mid = Math.floor(progress.snapshots.length / 2);
    const hasErr = (s: { readonly last_error?: string }) =>
      typeof s.last_error === "string" && s.last_error.length > 0;
    const early = progress.snapshots.slice(0, mid).filter(hasErr).length;
    const late = progress.snapshots.slice(mid).filter(hasErr).length;
    if (early > 0) {
      const reductionPct = Math.trunc(((early - late) * 100) / early);
      if (reductionPct > 50) return 100;
      if (reductionPct > 0) return 75;
      if (reductionPct === 0) return 40;
    }
  }
  if (progress && progress.no_progress_count >= 3) return 10;
  return 40;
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
