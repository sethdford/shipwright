/** Each run of a history as one line: which issue, how far it came, and how it ended. Pure (F1). */
import { endsRun, type RunEvent } from "./run-history";
import { issueRunId } from "./run-signals";

/** `stopped`: a newer run of the same issue replaced it before it ended. */
export type RunStatus = "running" | "waiting" | "success" | "failure" | "stopped";

export interface RunSummary {
  readonly id: string;
  readonly issue?: string;
  readonly repo?: string;
  readonly status: RunStatus;
  readonly pipeline?: string;
  readonly goal?: string;
  readonly model?: string;
  readonly prUrl?: string;
  readonly merged: boolean;
  readonly lastStage?: string;
  readonly stages: readonly string[];
  readonly selfHealCycles: number;
  readonly startedAt: string;
  readonly lastTs: string;
  readonly durationS: number;
  readonly costUsd: number;
}

type Draft = { -readonly [K in keyof RunSummary]: RunSummary[K] };

const isOpen = (run: Draft): boolean => run.status === "running" || run.status === "waiting";
const starts = (e: RunEvent): boolean =>
  e.type === "pipeline.started" || e.type === "pipeline_start";

/** Two repositories can both have an issue #5. An event that names none may be about either. */
export const sameRepo = (a: string | undefined, b: string | undefined): boolean =>
  !a || !b || a === b;

class Runs {
  readonly all: Draft[] = [];
  private readonly byId = new Map<string, Draft>();

  private open(e: RunEvent): Draft {
    const issue = e.issue === undefined ? undefined : String(e.issue);
    for (const older of this.all) {
      const again = older.issue === issue && sameRepo(older.repo, e.repo);
      if (issue !== undefined && again && isOpen(older)) older.status = "stopped";
    }
    const id = e.run_id ?? (typeof e.job_id === "string" ? e.job_id : undefined);
    const run: Draft = {
      id: id ?? (issue === undefined ? `run-${this.all.length + 1}` : `issue-${issue}`),
      ...(issue === undefined ? {} : { issue }),
      ...(e.repo ? { repo: e.repo } : {}),
      status: "running",
      merged: false,
      stages: [],
      selfHealCycles: 0,
      startedAt: e.ts,
      lastTs: e.ts,
      durationS: 0,
      costUsd: 0,
    };
    this.all.push(run);
    if (id) this.byId.set(id, run);
    return run;
  }

  /** The run that the event is about: by its id, else the open run of its issue. */
  find(e: RunEvent): Draft | undefined {
    if (e.run_id) return this.byId.get(e.run_id);
    const issue = e.issue === undefined ? undefined : String(e.issue);
    return this.all.findLast(
      (run) => isOpen(run) && run.issue === issue && sameRepo(run.repo, e.repo),
    );
  }

  forEvent(e: RunEvent): Draft | undefined {
    // A resumed run starts again under the id it had.
    if (starts(e)) return (e.run_id && this.byId.get(e.run_id)) || this.open(e);
    return this.find(e) ?? (endsRun(e) ? this.open(e) : undefined);
  }
}

function endStatus(e: RunEvent): RunStatus {
  const failed = e.type === "pipeline_failed" || e.result === "failure" || e.result === "failed";
  return failed ? "failure" : "success";
}

function applyReap(run: Draft, e: RunEvent): void {
  if (run.status !== "running") return;
  if (e.result === "waiting" || e.result === "success") run.status = e.result;
  else run.status = "failure";
}

function applyStage(run: Draft, e: RunEvent): void {
  if (!e.stage) return;
  run.lastStage = e.stage;
  if (e.type === "stage.gate_waiting") run.status = "waiting";
  if (e.type !== "stage.completed") return;
  run.stages = [...run.stages, e.stage];
  if (e.stage === "merge") run.merged = true;
}

function applyEvent(run: Draft, e: RunEvent): void {
  if (e.type === "daemon.reap") {
    applyReap(run, e);
    return;
  }
  run.lastTs = e.ts || run.lastTs;
  run.pipeline = e.pipeline ?? run.pipeline;
  run.goal = e.goal || run.goal;
  run.model = e.model ?? run.model;
  run.prUrl = e.pr_url ?? run.prUrl;
  if (starts(e)) run.status = "running";
  if (e.type === "pipeline.self_heal") run.selfHealCycles += 1;
  applyStage(run, e);
  if (!endsRun(e)) return;
  run.status = endStatus(e);
  const older = typeof e.duration_secs === "number" ? e.duration_secs : 0;
  run.durationS += e.duration_s ?? older;
  run.costUsd += e.cost_usd ?? 0;
}

const TELLS_ABOUT_A_RUN = /^(?:pipeline[._]|stage\.|daemon\.reap$)/;

/** Every run of the history, oldest first. */
export function summarizeRuns(events: readonly RunEvent[]): readonly RunSummary[] {
  const runs = new Runs();
  for (const e of events) {
    if (!TELLS_ABOUT_A_RUN.test(e.type)) continue;
    const run = runs.forEvent(e);
    if (run) applyEvent(run, e);
  }
  return runs.all;
}

export interface RunCounts {
  readonly total: number;
  readonly active: number;
  readonly waiting: number;
  readonly succeeded: number;
  readonly failed: number;
}

export function countRuns(runs: readonly RunSummary[]): RunCounts {
  const count = (status: RunStatus) => runs.filter((run) => run.status === status).length;
  return {
    total: runs.length,
    active: count("running"),
    waiting: count("waiting"),
    succeeded: count("success"),
    failed: count("failure"),
  };
}

export interface DaemonJob {
  readonly issue: number;
  /** Only from a daemon that works next to those of other repositories. */
  readonly repo?: string;
  readonly title: string;
  readonly pid?: number;
  readonly startedAt: string;
}

export interface DaemonHistory {
  readonly startedAt: string | null;
  readonly lastPoll: string | null;
  readonly active: readonly DaemonJob[];
  /** Jobs that ended, oldest first. `result` is `waiting` when a person has to approve a stage. */
  readonly ended: readonly { readonly job: DaemonJob; readonly event: RunEvent }[];
}

/** What the daemon has in hand, and what it finished. */
export function daemonHistory(events: readonly RunEvent[]): DaemonHistory {
  const active = new Map<string, DaemonJob>();
  const ended: { job: DaemonJob; event: RunEvent }[] = [];
  let startedAt: string | null = null;
  let lastPoll: string | null = null;
  for (const e of events) {
    const issue = Number(e.issue);
    const key = issueRunId(issue, e.repo);
    const named = { issue, ...(e.repo ? { repo: e.repo } : {}) };
    if (e.type === "daemon.started") startedAt = e.ts;
    else if (e.type === "daemon.poll") lastPoll = e.ts;
    else if (e.type === "daemon.spawn") {
      const pid = typeof e.pid === "number" ? { pid: e.pid } : {};
      active.set(key, { ...named, title: e.title ?? "", ...pid, startedAt: e.ts });
    } else if (e.type === "daemon.reap") {
      const job = active.get(key) ?? { ...named, title: "", startedAt: e.ts };
      active.delete(key);
      ended.push({ job, event: e });
    }
  }
  return { startedAt, lastPoll, active: [...active.values()], ended };
}

const END_MARKS: Readonly<Record<string, string>> = { success: "✓", waiting: "⏸" };

/** The sign in front of a run that ended. One that waits for a person has not failed. */
export const endMark = (result: string): string => END_MARKS[result] ?? "✗";
