/** The daemon part of `shipwright status`, from the run history. */
import type { DaemonStateSnapshot, StatusEventRecord } from "../../contexts/observability";
import type { RunEvent } from "../../shared/kernel/run-history";
import { issueRef } from "../../shared/kernel/run-signals";
import type { DaemonHistory, DaemonJob } from "../../shared/kernel/run-summary";

const RECENT = 20;
const SHOWN_EVENTS = new Set([
  "daemon.spawn",
  "daemon.reap",
  "stage.started",
  "stage.completed",
  "daemon.poll",
]);

type About = { readonly issue: number; readonly repo?: string };
const refOf = ({ issue, repo }: About) => issueRef(issue, repo);

const named = ({ issue, repo }: DaemonJob) => ({ issue, ...(repo ? { repo } : {}) });

const toJob = (job: DaemonJob) => ({
  ...named(job),
  title: job.title,
  started_at: job.startedAt,
  ...(job.pid === undefined ? {} : { pid: job.pid }),
});

const toCompletion = ({ job, event }: DaemonHistory["ended"][number]) => ({
  ...named(job),
  result: event.result ?? "unknown",
  duration: typeof event.duration === "string" ? event.duration : undefined,
  completed_at: event.ts,
});

/** Null when no daemon ever wrote to this history. */
export function daemonSnapshot(
  history: DaemonHistory,
  waiting: readonly About[],
  pid: number | null,
): DaemonStateSnapshot | null {
  const { startedAt, lastPoll, active, ended } = history;
  if (startedAt === null && active.length === 0 && ended.length === 0) return null;
  const jobs = [...active, ...ended.map(({ job }) => job)].filter((job) => job.title);
  return {
    running: pid !== null,
    pid,
    started_at: startedAt,
    last_poll: lastPoll,
    active_jobs: active.map(toJob),
    queued: waiting.map(refOf),
    recent_completions: ended.slice(-RECENT).reverse().map(toCompletion),
    titles: Object.fromEntries(jobs.map((job) => [refOf(job), job.title])),
  };
}

export function recentDaemonEvents(events: readonly RunEvent[]): readonly StatusEventRecord[] {
  return events.filter((event) => SHOWN_EVENTS.has(event.type)).slice(-8);
}
