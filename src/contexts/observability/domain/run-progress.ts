/** How a run went on, step by step, from what it wrote in the run history. Pure (F1). */
import type { RunEvent } from "../../../shared/kernel/run-history";
import { type RunStatus, type RunSummary, summarizeRuns } from "../../../shared/kernel/run-summary";
import type { ProgressRecord, ProgressSnapshotEntry } from "./vitals";

export interface RunProgress {
  readonly issue: string;
  readonly stage: string;
  readonly iteration: number;
  readonly elapsed: string;
  readonly status: RunStatus;
  readonly progress: ProgressRecord;
  readonly errors: { readonly total: number; readonly unique: number };
}

export interface WantedRun {
  readonly runId: string;
  readonly issue: string;
}

const isStageEnd = (e: RunEvent) => e.type === "stage.completed" || e.type === "stage.failed";
const words = (value: unknown): string => (typeof value === "string" ? value : "");
const count = (value: unknown): number => (typeof value === "number" ? value : 0);

/** One finished stage or one tested round of the build loop. */
function snapshotOf(e: RunEvent): ProgressSnapshotEntry | null {
  if (isStageEnd(e)) {
    const error = e.type === "stage.failed" ? words(e.error) || "failed" : "";
    return { stage: e.stage, iteration: 0, last_error: error, ts: e.ts };
  }
  if (e.type !== "loop.test_gate") return null;
  return {
    stage: "build",
    iteration: count(e.iteration),
    diff_lines: count(e.insertions),
    last_error: e.passed === true ? "" : words(e.error) || "tests failed",
    ts: e.ts,
  };
}

/** How many rounds in a row brought nothing new, up to now. */
function idleRounds(events: readonly RunEvent[]): number {
  let idle = 0;
  for (const e of events) {
    if (isStageEnd(e)) idle = 0;
    if (e.type !== "loop.progress") continue;
    idle = e.kind === "stalled" || e.kind === "plateau" ? idle + 1 : 0;
  }
  return idle;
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
  const snapshots = own.map(snapshotOf).filter((s) => s !== null);
  const errors = snapshots.map((s) => s.last_error ?? "").filter(Boolean);
  return {
    issue: run.issue ?? "",
    stage: run.lastStage ?? "unknown",
    iteration: snapshots.findLast((s) => (s.iteration ?? 0) > 0)?.iteration ?? 0,
    elapsed: elapsedOf(run, now),
    status: run.status,
    progress: { snapshots, no_progress_count: idleRounds(own) },
    errors: { total: errors.length, unique: new Set(errors.map(signature)).size },
  };
}
