/**
 * The odds that the next run on an issue ships, from what earlier runs did. Below ten ended runs
 * there are none. Pure (F1).
 */
import { quantile, shrunk, wilson } from "../../../shared/kernel/odds";
import type { PastRun } from "../../../shared/kernel/past-runs";
import type { RiskLevel } from "./issue-risk";

/** Older runs were made by an older Shipwright. */
export const RECENT_RUNS = 20;
export const MIN_RUNS = 10;
/** How many runs the usual odds count for, next to the runs most like this one. */
const PRIOR_WEIGHT = 4;

export interface RunOdds {
  /** Ended runs of this repository that the odds rest on. */
  readonly runs: number;
  readonly shipped: number;
  /** The chance that the next run ships, from 0 to 1. */
  readonly chance: number;
  /** 95% interval of what the runs like this one did. */
  readonly low: number;
  readonly high: number;
  /** Recent runs most like this one: a first or a repeated try, of an issue of the same size. */
  readonly alike: number;
  readonly alikeShipped: number;
  /** Runs of this issue that failed in a row, up to now. */
  readonly failedTries: number;
  /** The stage where most of the recent failures happened, and how many did. */
  readonly weakStage: { readonly stage: string; readonly failures: number } | null;
  /** What runs that shipped took: the middle and the slowest tenth. */
  readonly seconds: { readonly usual: number; readonly slow: number } | null;
  readonly costUsd: { readonly usual: number; readonly high: number } | null;
}

export interface NextRun {
  readonly issue: string | null;
  /** What the triage said: `fast`, `standard` or `full`. Null when nobody said. */
  readonly size: string | null;
}

/** Each run with whether the run of its issue before it had failed. */
function withTries(past: readonly PastRun[]) {
  const failed = new Map<string, number>();
  const tried = past.map((run) => {
    const issue = run.issue ?? run.id;
    const again = (failed.get(issue) ?? 0) > 0;
    failed.set(issue, run.shipped ? 0 : (failed.get(issue) ?? 0) + 1);
    return { run, again };
  });
  return { tried, failed };
}

function weakest(failed: readonly PastRun[]): RunOdds["weakStage"] {
  const tally = new Map<string, number>();
  for (const { failedStage, stages } of failed) {
    const stage = failedStage ?? stages.at(-1)?.stage;
    if (stage) tally.set(stage, (tally.get(stage) ?? 0) + 1);
  }
  const [top] = [...tally].toSorted((a, b) => b[1] - a[1]);
  return top ? { stage: top[0], failures: top[1] } : null;
}

function spread(values: readonly number[]): { usual: number; slow: number } | null {
  const [usual, slow] = [quantile(values, 0.5), quantile(values, 0.9)];
  return usual === null || slow === null ? null : { usual, slow };
}

export function oddsOfNextRun(past: readonly PastRun[], { issue, size }: NextRun): RunOdds | null {
  const recent = past.slice(-RECENT_RUNS);
  if (recent.length < MIN_RUNS) return null;
  const shipped = recent.filter((run) => run.shipped);
  const usual = (shipped.length + 1) / (recent.length + 2);
  const { tried, failed } = withTries(past);
  const failedTries = issue === null ? 0 : (failed.get(issue) ?? 0);
  const alike = tried
    .slice(-RECENT_RUNS)
    .filter(({ run, again }) => again === failedTries > 0 && (!size || run.size === size))
    .map(({ run }) => run);
  const alikeShipped = alike.filter((run) => run.shipped).length;
  const cost = spread(shipped.flatMap((run) => (run.costUsd > 0 ? [run.costUsd] : [])));
  return {
    runs: recent.length,
    shipped: shipped.length,
    chance: shrunk(alikeShipped, alike.length, usual, PRIOR_WEIGHT),
    ...wilson(alikeShipped, alike.length),
    alike: alike.length,
    alikeShipped,
    failedTries,
    weakStage: weakest(recent.filter((run) => !run.shipped)),
    seconds: spread(shipped.map((run) => run.endedAt - run.startedAt)),
    costUsd: cost ? { usual: cost.usual, high: cost.slow } : null,
  };
}

/** How likely the run is to fail. It decides how much help a run gets, not whether it may start. */
export function levelOfOdds({ chance }: RunOdds): RiskLevel {
  if (chance >= 0.75) return "low";
  if (chance >= 0.5) return "medium";
  return chance >= 0.25 ? "high" : "critical";
}
