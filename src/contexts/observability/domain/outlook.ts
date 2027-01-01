/**
 * How a run that is at work will probably end: what became of the earlier runs that had been in the
 * same stage for as long. It says nothing before enough runs have ended. Pure (F1).
 */
import { quantile, shrunk, wilson } from "../../../shared/kernel/odds";
import { type PastRun, secondsIn } from "../../../shared/kernel/past-runs";

/** Older runs were made by an older Shipwright. */
export const RECENT_RUNS = 20;
/** Fewer runs than this say nothing. */
export const MIN_RUNS = 10;
/** Fewer runs than this in the same place cannot call for ending one. */
export const MIN_ALIKE = 5;
/** How many runs the usual chance counts for, next to the runs in the same place. */
const PRIOR_WEIGHT = 2;

export interface Place {
  readonly stage: string;
  readonly secondsInStage: number;
}

export interface Outlook {
  /** Earlier runs that the judgement is built on. */
  readonly recent: number;
  /** How many of them shipped, from 0 to 1. */
  readonly usualChance: number;
  /** The chance that this run ships, from the runs that had been in this place. */
  readonly chance: number;
  readonly low: number;
  readonly high: number;
  /** Earlier runs that stayed in this stage at least as long. */
  readonly alike: number;
  /** What the stage takes in runs that ship: the middle, and the slowest tenth. Null when none had it. */
  readonly stageUsualS: number | null;
  readonly stageSlowS: number | null;
  /** What runs that shipped still needed from this place. */
  readonly toFinishS: number | null;
  /** Working time for each run that shipped, failed tries included: what a fresh start costs. */
  readonly freshStartS: number | null;
}

const spent = (run: PastRun): number => run.endedAt - run.startedAt;

/** From the end of `stage`'s longest try to the end of the run, plus what was left of that try. */
function leftAfter(run: PastRun, { stage, secondsInStage }: Place): number {
  const longest = secondsIn(run, stage) ?? 0;
  const at = run.stages.findLastIndex((s) => s.stage === stage && s.seconds === longest);
  const later = run.stages.slice(at + 1).reduce((sum, s) => sum + (s.seconds ?? 0), 0);
  return longest - secondsInStage + later;
}

export function outlookFor(place: Place, past: readonly PastRun[]): Outlook | null {
  const recent = past.slice(-RECENT_RUNS);
  if (recent.length < MIN_RUNS) return null;
  const shipped = recent.filter((run) => run.shipped);
  const usualChance = (shipped.length + 1) / (recent.length + 2);
  const stayed = (run: PastRun) => (secondsIn(run, place.stage) ?? -1) >= place.secondsInStage;
  const alike = recent.filter(stayed);
  const good = alike.filter((run) => run.shipped);
  const took = shipped.flatMap((run) => secondsIn(run, place.stage) ?? []);
  const worked = recent.reduce((sum, run) => sum + spent(run), 0);
  return {
    recent: recent.length,
    usualChance,
    chance: shrunk(good.length, alike.length, usualChance, PRIOR_WEIGHT),
    ...wilson(good.length, alike.length),
    alike: alike.length,
    stageUsualS: quantile(took, 0.5),
    stageSlowS: quantile(took, 0.9),
    toFinishS: quantile(
      good.map((run) => leftAfter(run, place)),
      0.5,
    ),
    freshStartS: shipped.length > 0 ? Math.round(worked / shipped.length) : null,
  };
}

export type VitalsVerdict = "unknown" | "continue" | "warn" | "intervene" | "abort" | "ended";

/**
 * `abort` only when going on costs more time for each run that ships than starting again, and enough
 * runs were in this place to say so. It is advice: nothing stops a run because of it.
 */
export function verdictOnOutlook(o: Outlook | null, place: Place): VitalsVerdict {
  if (!o) return "unknown";
  const goingOnS = o.toFinishS === null ? Number.POSITIVE_INFINITY : o.toFinishS / o.chance;
  const unlikely = o.chance < o.usualChance / 2;
  const freshIsCheaper = o.freshStartS !== null && goingOnS > o.freshStartS;
  if (unlikely && freshIsCheaper && o.alike >= MIN_ALIKE) return "abort";
  if (unlikely) return "intervene";
  const slow = o.stageSlowS !== null && place.secondsInStage > o.stageSlowS;
  return slow || o.chance < o.usualChance * 0.8 ? "warn" : "continue";
}
