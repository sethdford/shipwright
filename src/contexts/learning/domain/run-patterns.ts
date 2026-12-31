/** What the history of runs says about the next one. Pure: an adapter reads the history. */
import { quantile } from "../../../shared/kernel/odds";
import type { PastRun } from "../../../shared/kernel/past-runs";
import type { RunEvent } from "../../../shared/kernel/run-history";
import { summarizeRuns } from "../../../shared/kernel/run-summary";
import type { LessonRecord } from "./run-lessons";

const DAY_MS = 86_400_000;
const FAILURE_WINDOW_MS = 30 * DAY_MS;
const RECENT_RUNS = 10;
/** Fewer runs say nothing yet. */
const MIN_RUNS = 5;

/**
 * The events of one repository: runs of several share one store and may even share issue numbers.
 * Runs from before the journal named the repository count for each of them.
 */
export const ofRepo = (events: readonly RunEvent[], repo: string): readonly RunEvent[] =>
  events.filter((e) => typeof e.repo !== "string" || e.repo === repo);

/** The records of what runs learned, out of the history that also holds everything else. */
export const lessonRecordsIn = (events: readonly RunEvent[]): readonly LessonRecord[] =>
  events.filter((e) => e.type === "learning.run-lesson").map((e) => e as unknown as LessonRecord);

export interface RecurringSymptom {
  readonly symptom: string;
  readonly stage: string;
  /** How many issues met it. Repeated tries on one issue count once. */
  readonly issues: number;
  /** Unix seconds of the last time that each issue met it, the newest first. */
  readonly seenAt: readonly number[];
}

/** The failures of the last 30 days that more than one issue ran into, the most frequent first. */
export function recurringSymptoms(
  events: readonly RunEvent[],
  nowMs: number,
): readonly RecurringSymptom[] {
  const issueOf = new Map(
    events.filter((e) => e.type === "pipeline.started").map((e) => [e.run_id, e.issue]),
  );
  const seen = new Map<string, { symptom: string; stage: string; issues: Map<string, number> }>();
  for (const r of lessonRecordsIn(events)) {
    if (r.kind !== "failure" || !r.symptom) continue;
    if (nowMs - Date.parse(r.at) > FAILURE_WINDOW_MS) continue;
    const { symptom, stage = "build" } = r;
    const entry = seen.get(r.signature) ?? { symptom, stage, issues: new Map() };
    const issue = String(issueOf.get(r.runId) ?? r.runId);
    const at = Math.floor(Date.parse(r.at) / 1000);
    entry.issues.set(issue, Math.max(at, entry.issues.get(issue) ?? 0));
    seen.set(r.signature, entry);
  }
  return [...seen.values()]
    .map(({ symptom, stage, issues }) => {
      const seenAt = [...issues.values()].toSorted((a, b) => b - a);
      return { symptom, stage, issues: issues.size, seenAt };
    })
    .filter((s) => s.issues > 1)
    .sort((a, b) => b.issues - a.issues);
}

export interface RecentQuality {
  /** 100 for a run that shipped at once, 50 for one that repaired itself, 0 for a failed one. */
  readonly avgScore: number;
  /** Runs in which the red team broke the change. */
  readonly criticalFindings: number;
}

/** How well the last runs built. Null while there are too few runs that came as far as a build. */
export function recentQuality(events: readonly RunEvent[]): RecentQuality | null {
  const built = summarizeRuns(events)
    .filter((run) => run.status === "success" || run.status === "failure")
    .filter((run) => run.lastStage === "build" || run.stages.includes("build"))
    .slice(-RECENT_RUNS);
  if (built.length < MIN_RUNS) return null;
  const scores = built.map((run) => {
    if (run.status === "failure") return 0;
    return run.selfHealCycles > 0 ? 50 : 100;
  });
  const broken = new Set(
    events
      .filter((e) => e.type === "pipeline.merge_verdict")
      .filter((e) => (e.facts as { redteamFailed?: unknown } | null)?.redteamFailed === true)
      .map((e) => e.run_id),
  );
  return {
    avgScore: scores.reduce<number>((sum, score) => sum + score, 0) / scores.length,
    criticalFindings: built.filter((run) => broken.has(run.id)).length,
  };
}

const USUAL_OF = 20;

/** How many seconds a stage usually takes: the median of its last 20 good ones, or null. */
export function usualStageSeconds(runs: readonly PastRun[], stage: string): number | null {
  const took = runs
    .flatMap((run) => run.stages)
    .flatMap((s) => (s.stage === stage && s.ok && s.seconds !== null ? [s.seconds] : []))
    .slice(-USUAL_OF);
  return took.length < MIN_RUNS ? null : quantile(took, 0.5);
}
