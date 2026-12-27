/**
 * Compares the contestants of the public benchmark by the rules in docs/benchmark/public.md.
 * Those rules were written before the first run, so a change here is a change of the rules.
 */
import { seededRandom } from "../../src/shared/kernel/numbers";
import type { Trial } from "./trials";

/** A number, and the range that holds it in 95 of 100 repeats with other tasks of this kind. */
export interface Estimate {
  readonly value: number;
  readonly low: number;
  readonly high: number;
}

export interface Contestant {
  readonly agent: string;
  readonly tasks: number;
  readonly tries: number;
  readonly solved: number;
  readonly wrong: number;
  readonly gaveUp: number;
  /** Tries that the account, the network or the machine broke. They count nowhere else. */
  readonly invalid: number;
  readonly solveRate: Estimate;
  /** Everything it spent, divided by the tries it solved. Null when a cost is unknown. */
  readonly costPerSolved: Estimate | null;
  readonly unknownCosts: number;
  readonly medianMinutes: number | null;
}

/** `wins`: the ranges do not overlap. `ahead` and `behind`: only the task by task difference is clear. */
export type Verdict = "wins" | "ahead" | "no difference shown" | "behind" | "loses";

export interface Comparison {
  readonly ours: Contestant;
  readonly theirs: Contestant;
  /** Our solve rate minus theirs, on the tasks that both tried. */
  readonly difference: Estimate;
  readonly verdict: Verdict;
  /** Tasks where one of the two has no valid try. They are left out for both. */
  readonly leftOut: readonly string[];
}

const RESAMPLES = 10_000;

interface TaskScore {
  readonly rate: number;
  readonly tries: number;
  readonly solved: number;
  readonly cost: number;
}

const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);
const mean = (xs: readonly number[]): number => sum(xs) / xs.length;

function median(xs: readonly number[]): number | null {
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const [low, high] = [sorted[mid - (sorted.length % 2 === 0 ? 1 : 0)], sorted[mid]];
  return low === undefined || high === undefined ? null : (low + high) / 2;
}

/**
 * Draws whole tasks again and again. Three tries at one task say much the same thing, so counting them
 * as three separate results would make the range too narrow.
 */
export function estimate<T>(tasks: readonly T[], of: (sample: readonly T[]) => number): Estimate {
  const random = seededRandom(20_261_227);
  const draw = () => tasks[Math.floor(random() * tasks.length)] as T;
  const values = Array.from({ length: RESAMPLES }, () => of(tasks.map(draw))).sort((a, b) => a - b);
  const at = (share: number) => values[Math.round(share * (RESAMPLES - 1))] ?? Number.NaN;
  return { value: of(tasks), low: at(0.025), high: at(0.975) };
}

const valid = (trials: readonly Trial[]) => trials.filter((t) => t.outcome !== "invalid");

function scoreOf(trials: readonly Trial[]): TaskScore {
  const solved = trials.filter((t) => t.outcome === "solved").length;
  const cost = sum(trials.map((t) => t.costUsd ?? 0));
  return { rate: solved / trials.length, tries: trials.length, solved, cost };
}

function byTask(trials: readonly Trial[], tasks: readonly string[]): readonly TaskScore[] {
  return tasks.map((task) => scoreOf(valid(trials).filter((t) => t.task === task)));
}

function contestant(all: readonly Trial[], tasks: readonly string[]): Contestant {
  const trials = all.filter((t) => tasks.includes(t.task));
  const counted = valid(trials);
  const scores = byTask(trials, tasks);
  const count = (outcome: Trial["outcome"]) => trials.filter((t) => t.outcome === outcome).length;
  const unknownCosts = counted.filter((t) => t.costUsd === null).length;
  const spent = (s: readonly TaskScore[]) =>
    sum(s.map((x) => x.cost)) / sum(s.map((x) => x.solved));
  return {
    agent: all[0]?.agent ?? "",
    tasks: tasks.length,
    tries: counted.length,
    solved: count("solved"),
    wrong: count("wrong"),
    gaveUp: count("gave_up"),
    invalid: count("invalid"),
    solveRate: estimate(scores, (s) => mean(s.map((x) => x.rate))),
    costPerSolved: unknownCosts > 0 || count("solved") === 0 ? null : estimate(scores, spent),
    unknownCosts,
    medianMinutes: median(counted.flatMap((t) => t.minutes ?? [])),
  };
}

function verdictOf(ours: Estimate, theirs: Estimate, difference: Estimate): Verdict {
  if (ours.low > theirs.high) return "wins";
  if (ours.high < theirs.low) return "loses";
  if (difference.low > 0) return "ahead";
  return difference.high < 0 ? "behind" : "no difference shown";
}

export function compare(ours: readonly Trial[], theirs: readonly Trial[]): Comparison {
  const tried = (trials: readonly Trial[]) => new Set(valid(trials).map((t) => t.task));
  const [a, b] = [tried(ours), tried(theirs)];
  const all = [...new Set([...ours, ...theirs].map((t) => t.task))].sort();
  const both = all.filter((t) => a.has(t) && b.has(t));
  if (both.length === 0) throw new Error("there is no task that both contestants tried");
  const mine = byTask(ours, both);
  const pairs = byTask(theirs, both).map((t, i) => (mine[i]?.rate ?? 0) - t.rate);
  const [us, them] = [contestant(ours, both), contestant(theirs, both)];
  const difference = estimate(pairs, mean);
  return {
    ours: us,
    theirs: them,
    difference,
    verdict: verdictOf(us.solveRate, them.solveRate, difference),
    leftOut: all.filter((t) => !both.includes(t)),
  };
}
