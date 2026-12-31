/** Which one thing to try next, and what a trial showed (`shipwright optimize`, ADR-0100). Pure (F1). */
import {
  type ModelTrial,
  TRIAL_MIN_RUNS,
  TRIAL_STAGES,
  WORSE_BY_AT_MOST,
} from "../../../shared/kernel/model-trial";
import type { PastRun } from "../../../shared/kernel/past-runs";
import { type Comparison, compareWith, type Group, groupOf, shareOfStages } from "./optimize";

const CHEAPER: Readonly<Record<string, ModelTrial["model"]>> = { opus: "sonnet", sonnet: "haiku" };
/** A stage that takes less of the money than this is not worth a trial. */
const WORTH_IT = 0.1;

/**
 * How many runs each side needs before a difference of `WORSE_BY_AT_MOST` shows in most trials: the
 * usual rule of thumb for two rates (80% power at the 5% level).
 */
export function runsNeeded(past: readonly PastRun[]): number {
  const { shipped, runs } = groupOf("", past.slice(-20));
  const rate = (shipped + 1) / (runs + 2);
  const n = Math.ceil((16 * rate * (1 - rate)) / WORSE_BY_AT_MOST ** 2);
  return Math.max(TRIAL_MIN_RUNS, n);
}

export const makeTrial = (
  stage: ModelTrial["stage"],
  model: ModelTrial["model"],
  runs: number,
): ModelTrial => ({ id: `${stage}-${model}`, stage, model, runs });

export interface Proposal {
  readonly trial: ModelTrial;
  /** The share of the money that the stage takes now. */
  readonly money: number;
}

/** The stage that takes the most money and has a cheaper model to try. Null without known costs. */
export function proposeTrial(past: readonly PastRun[]): Proposal | null {
  for (const { stage, model, money } of shareOfStages(past)) {
    const at = TRIAL_STAGES.find((s) => s === stage);
    const cheaper = CHEAPER[/opus|sonnet/.exec(model ?? "")?.[0] ?? ""];
    if (!at || !cheaper || money === null || money < WORTH_IT) continue;
    const tried = past.some((run) => run.trial?.id === `${stage}-${cheaper}`);
    if (!tried) return { trial: makeTrial(at, cheaper, runsNeeded(past)), money };
  }
  return null;
}

export interface TrialResult {
  readonly trial: ModelTrial;
  readonly usual: Group;
  readonly other: Comparison;
  /** `running` until both sides have all their runs: a look before that would find what it hopes for. */
  readonly verdict: "running" | "adopt" | "drop" | "keep";
}

export function readTrial(trial: ModelTrial, past: readonly PastRun[]): TrialResult {
  const side = (arm: string) =>
    past.filter((run) => run.trial?.id === trial.id && run.trial.arm === arm);
  const usual = groupOf("usual model", side("usual"));
  const other = compareWith(usual, groupOf(trial.model, side("other")));
  const done = Math.min(usual.runs, other.runs) >= trial.runs;
  return { trial, usual, other, verdict: done ? conclude(usual, other) : "running" };
}

function conclude(usual: Group, other: Comparison): TrialResult["verdict"] {
  if (other.high < 0) return "drop";
  const [theirs, ours] = [other.costPerShippedUsd, usual.costPerShippedUsd];
  const cheaper = theirs !== null && ours !== null && theirs < ours;
  return cheaper && other.low >= -WORSE_BY_AT_MOST ? "adopt" : "keep";
}
