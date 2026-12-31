/** How a run went on, step by step, from what it wrote in the run history. Pure (F1). */
import type { RunEvent } from "../../../shared/kernel/run-history";
import { type RunStatus, type RunSummary, summarizeRuns } from "../../../shared/kernel/run-summary";

export interface RunProgress {
  readonly issue: string;
  readonly stage: string;
  /** The last round of the build loop that was tested, so that it agrees with `errors`. */
  readonly iteration: number;
  readonly elapsed: string;
  readonly status: RunStatus;
  readonly repo?: string;
  /** How long the run has been in its present stage. */
  readonly secondsInStage: number;
  readonly errors: { readonly total: number; readonly unique: number };
}

export interface WantedRun {
  readonly runId: string;
  readonly issue: string;
}

const isStageEnd = (e: RunEvent) => e.type === "stage.completed" || e.type === "stage.failed";
const words = (value: unknown): string => (typeof value === "string" ? value : "");
const count = (value: unknown): number => (typeof value === "number" ? value : 0);

/** What went wrong in a finished stage or a tested round of the build loop, or "". */
function errorOf(e: RunEvent): string {
  if (e.type === "stage.failed") return words(e.error) || "failed";
  if (e.type !== "loop.test_gate" || e.passed === true) return "";
  return words(e.error) || "tests failed";
}

/** The stage that has begun and not ended, and since when. */
function openStage(own: readonly RunEvent[]): { readonly stage: string; readonly since: number } {
  const last = own.findLast((e) => e.type === "stage.started" || isStageEnd(e));
  const { stage = "unknown", ts_epoch: since = 0 } = last ?? {};
  return { stage, since };
}

function elapsedOf(run: RunSummary, now: Date): string {
  const open = run.status === "running" || run.status === "waiting";
  const until = open ? now.getTime() : Date.parse(run.lastTs);
  const seconds = Math.max(0, Math.round((until - Date.parse(run.startedAt)) / 1000)) || 0;
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m`;
}

function choose(events: readonly RunEvent[], wanted: WantedRun): RunSummary | undefined {
  const runs = summarizeRuns(events);
  const here = runs.find((run) => run.id === wanted.runId);
  if (here && (!wanted.issue || here.issue === wanted.issue)) return here;
  return wanted.issue ? runs.findLast((run) => run.issue === wanted.issue) : undefined;
}

/** The run with that id, or else the last one of that issue. Null when the history has neither. */
export function runProgress(
  events: readonly RunEvent[],
  wanted: WantedRun,
  now: Date,
  signature: (error: string) => string,
): RunProgress | null {
  const run = choose(events, wanted);
  if (!run) return null;
  const own = events.filter((e) => e.run_id === run.id);
  const errors = own.map(errorOf).filter(Boolean);
  const { stage, since } = openStage(own);
  return {
    issue: run.issue ?? "",
    stage: run.lastStage ?? stage,
    iteration: count(own.findLast((e) => e.type === "loop.test_gate")?.iteration),
    elapsed: elapsedOf(run, now),
    status: run.status,
    ...(run.repo ? { repo: run.repo } : {}),
    secondsInStage: Math.max(0, Math.round(now.getTime() / 1000) - since),
    errors: { total: errors.length, unique: new Set(errors.map(signature)).size },
  };
}
