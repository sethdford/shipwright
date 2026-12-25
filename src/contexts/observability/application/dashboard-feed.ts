import type { RunEvent } from "../../../shared/kernel/run-history";
import type { IssueRef } from "../../../shared/kernel/run-signals";
import { summarizeRuns } from "../../../shared/kernel/run-summary";
import { type NamedHistory, nameIssues } from "../domain/issue-refs";
import type { DaemonJobRecord, DaemonStateSnapshot } from "../domain/status-types";
import type { MissionControlSources } from "./mission-control";

/** Enough for the dashboard's longest chart; the totals below count every event. */
const NEWEST_EVENTS = 5000;

const USAGE_LIMIT = /^daemon\.usage_limit_(?:paused|resumed|stopped|cleared)$/;

const amount = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;
const newest = (events: readonly RunEvent[], test: (type: string) => boolean): RunEvent | null =>
  events.findLast((event) => test(event.type)) ?? null;

function costsOf(events: readonly RunEvent[], midnight: number) {
  const byIssue: Record<string, number> = {};
  let [total, today] = [0, 0];
  for (const event of events) {
    if (event.type !== "cost.record") continue;
    const usd = amount(event.cost_usd);
    total += usd;
    if (event.ts_epoch >= midnight) today += usd;
    if (event.issue !== undefined) byIssue[event.issue] = (byIssue[event.issue] ?? 0) + usd;
  }
  return { total_usd: total, today_usd: today, by_issue: byIssue };
}

function jobOf(job: DaemonJobRecord, { ofJob }: NamedHistory, stages: ReadonlyMap<string, string>) {
  const startedMs = Date.parse(job.started_at ?? "");
  const issue = ofJob(job);
  return {
    ...job,
    issue,
    stage: stages.get(String(issue)) ?? "intake",
    ...(Number.isFinite(startedMs) ? { started_epoch: Math.floor(startedMs / 1000) } : {}),
  };
}

function daemonOf(daemon: DaemonStateSnapshot | null, history: NamedHistory) {
  const { events, ofJob, ofQueued } = history;
  const started = newest(events, (type) => type === "daemon.started");
  // Without that event the state comes from the file of an older daemon, which the dashboard reads.
  if (!daemon || !started) return null;
  const running = summarizeRuns(events).filter((run) => run.status === "running");
  const stages = new Map(running.map((run) => [run.issue ?? "", run.lastStage ?? "intake"]));
  return {
    ...daemon,
    max_parallel: amount(started.max_parallel) || null,
    active_jobs: daemon.active_jobs.map((job) => jobOf(job, history, stages)),
    recent_completions: daemon.recent_completions.map((job) => ({ ...job, issue: ofJob(job) })),
    queued: daemon.queued.map((ref) => ({
      issue: ofQueued(ref),
      title: daemon.titles?.[String(ref)] ?? "",
    })),
  };
}

const asRef = (issue: string): IssueRef => (/^\d+$/.test(issue) ? Number(issue) : issue);

/** The runs that a person can answer by the name of their issue. */
function waitingOf(events: readonly RunEvent[], titles: DaemonStateSnapshot["titles"]) {
  return summarizeRuns(events)
    .filter(
      (run) => run.status === "waiting" && run.lastStage && /(?:^|#)\d+$/.test(run.issue ?? ""),
    )
    .map((run) => ({
      issue: asRef(run.issue ?? ""),
      title: titles?.[run.issue ?? ""] || run.goal || "",
      stage: run.lastStage,
      requested_at: run.lastTs,
    }));
}

/**
 * All that the web dashboard shows about runs, read as every other view reads it. The dashboard is a
 * program of its own that never imports this code, so it asks for this instead of reading the store.
 */
export async function dashboardFeed(sources: MissionControlSources, now: Date) {
  const [told, daemon] = await Promise.all([sources.runEvents(), sources.readDaemonState()]);
  const history = nameIssues(told, daemon?.queued);
  const { events } = history;
  const midnight = Math.floor(new Date(now).setUTCHours(0, 0, 0, 0) / 1000);
  const budget = newest(events, (type) => type === "cost.budget_set");
  return {
    daemon: daemonOf(daemon, history),
    costs: costsOf(events, midnight),
    daily_budget_usd: budget?.enabled === true ? amount(budget.daily_budget_usd) : null,
    waiting: waitingOf(events, daemon?.titles),
    usage_limit: newest(events, (type) => USAGE_LIMIT.test(type)),
    events: events.filter((event) => event.type !== "daemon.poll").slice(-NEWEST_EVENTS),
  };
}
