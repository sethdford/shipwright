import { MIN_RUNS, type VitalsVerdict } from "./outlook";

export interface BudgetConfigRecord {
  readonly enabled: boolean;
  readonly dailyBudgetUsd: number;
}

export type BudgetTrajectory = "ok" | "warn" | "stop";

export interface ParsedPipelineState {
  readonly stage: string;
  readonly iteration: number;
  readonly elapsed: string;
  readonly issue: string;
  readonly status: string;
  readonly runId: string;
}

export interface VitalsReport {
  /** The chance that the run ships, in percent. Null when too few runs have ended to say, or it has ended. */
  readonly health_score: number | null;
  readonly verdict: VitalsVerdict;
  readonly recommended_action: string;
  /** What the score rests on. */
  readonly evidence: {
    readonly runs: number;
    readonly runs_in_this_place: number;
    readonly usual_score: number;
    readonly low: number;
    readonly high: number;
  } | null;
  readonly pace: {
    readonly in_stage_s: number;
    readonly usual_s: number | null;
    readonly slow_s: number | null;
    readonly to_finish_s: number | null;
    readonly fresh_start_s: number | null;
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
  readonly ts: string;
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

const ACTIONS: Readonly<Record<VitalsVerdict, string>> = {
  unknown: `nothing yet: fewer than ${MIN_RUNS} runs have ended here`,
  continue: "let it work",
  warn: "look at it when you can: it is slower or less likely to ship than usual",
  intervene: "look at it now: runs in this place seldom ship",
  abort: "stop it and start again: that takes less time for each run that ships",
  ended: "nothing: the run has ended",
};

export const recommendedActionFor = (verdict: VitalsVerdict): string => ACTIONS[verdict];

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
