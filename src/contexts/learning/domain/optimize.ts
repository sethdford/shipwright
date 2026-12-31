/**
 * What the past runs say about the settings a run can have (`shipwright optimize`). Runs were not put
 * into these groups by chance, so a difference is a reason to try something, not a proof: only a trial
 * proves it (`trial.ts`). Pure (F1).
 */
import { type Interval, quantile, rateDifference } from "../../../shared/kernel/odds";
import { groupBy } from "../../../shared/kernel/order";
import type { PastRun, PastStage } from "../../../shared/kernel/past-runs";

/** Fewer runs than this in a group say nothing. */
export const MIN_GROUP = 10;
/** Where time and money go now, not long ago. */
const RECENT_RUNS = 20;

export interface Group {
  readonly value: string;
  readonly runs: number;
  readonly shipped: number;
  readonly usualSeconds: number | null;
  /** What all its runs cost for each one that shipped. Null while a cost is unknown. */
  readonly costPerShippedUsd: number | null;
}

export type Verdict = "too few runs" | "ships more" | "ships less" | "no clear difference";

export interface Comparison extends Group, Interval {
  /** Share of runs that shipped, minus that of the usual value. */
  readonly gain: number;
  readonly verdict: Verdict;
}

export interface SettingStudy {
  readonly setting: string;
  readonly usual: Group;
  readonly others: readonly Comparison[];
}

export function groupOf(value: string, runs: readonly PastRun[]): Group {
  const shipped = runs.filter((run) => run.shipped);
  const cost = runs.reduce((sum, run) => sum + run.costUsd, 0);
  const known = shipped.length > 0 && runs.every((run) => run.costUsd > 0);
  return {
    value,
    runs: runs.length,
    shipped: shipped.length,
    usualSeconds: quantile(
      shipped.map((run) => run.endedAt - run.startedAt),
      0.5,
    ),
    costPerShippedUsd: known ? cost / shipped.length : null,
  };
}

const asRate = (g: Group) => ({ wins: g.shipped, runs: g.runs });

function verdictOf(a: Group, b: Group, { low, high }: Interval): Verdict {
  if (Math.min(a.runs, b.runs) < MIN_GROUP) return "too few runs";
  if (low > 0) return "ships more";
  return high < 0 ? "ships less" : "no clear difference";
}

export function compareWith(usual: Group, other: Group): Comparison {
  const difference = rateDifference(asRate(other), asRate(usual));
  return { ...other, ...difference, verdict: verdictOf(other, usual, difference) };
}

const modelOf = (stage: string) => (run: PastRun) =>
  run.stages.findLast((s) => s.stage === stage && s.model)?.model;

const SETTINGS: readonly (readonly [string, (run: PastRun) => string | undefined])[] = [
  ["template", (run) => run.template],
  ["team", (run) => run.topology],
  ["model of plan", modelOf("plan")],
  ["model of build", modelOf("build")],
  ["model of review", modelOf("review")],
];

/** Every setting that had more than one value, compared with its most frequent one. */
export function studySettings(past: readonly PastRun[]): readonly SettingStudy[] {
  return SETTINGS.flatMap(([setting, valueIn]) => {
    const byValue = groupBy(past, valueIn);
    const [usual, ...others] = [...byValue]
      .flatMap(([value, runs]) => (value ? [groupOf(value, runs)] : []))
      .toSorted((a, b) => b.runs - a.runs);
    if (!usual || others.length === 0) return [];
    return [{ setting, usual, others: others.map((other) => compareWith(usual, other)) }];
  });
}

export interface StageShare {
  readonly stage: string;
  readonly model: string | null;
  /** Share of the time and of the money of the recent runs, from 0 to 1. */
  readonly time: number;
  readonly money: number | null;
}

/** Where the time and the money of the last runs went, the most expensive stage first. */
export function shareOfStages(past: readonly PastRun[]): readonly StageShare[] {
  const stages = past.slice(-RECENT_RUNS).flatMap((run) => run.stages);
  const sum = (list: readonly PastStage[], of: (s: PastStage) => number | null) =>
    list.reduce((total, s) => total + (of(s) ?? 0), 0);
  const [allTime, allMoney] = [sum(stages, (s) => s.seconds), sum(stages, (s) => s.costUsd)];
  if (allTime === 0) return [];
  return [...groupBy(stages, (s) => s.stage)]
    .map(([stage, own]) => ({
      stage,
      model: own.findLast((s) => s.model)?.model ?? null,
      time: sum(own, (s) => s.seconds) / allTime,
      money: allMoney > 0 ? sum(own, (s) => s.costUsd) / allMoney : null,
    }))
    .toSorted((a, b) => (b.money ?? 0) - (a.money ?? 0) || b.time - a.time);
}
