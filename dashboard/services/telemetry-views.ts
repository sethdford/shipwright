/** Pure telemetry view builders (metrics history, timeline, activity feed) extracted from dashboard/server.ts. */

import type { DaemonEvent } from "../types/index.js";
import { computeDoraGrades, type DoraGradesSummary } from "./dora-grades.js";
import { type IssueRef, issueNumber, parseIssueRef } from "./issue-ref.js";
import { computeFactoryEconomics, type FactoryEconomics } from "./metrics-transforms.js";

export interface TimelineSegment {
  stage: string;
  start: string;
  end: string | null;
  status: "complete" | "running" | "waiting" | "failed";
}

export interface TimelineEntry {
  issue: IssueRef;
  title: string;
  segments: TimelineSegment[];
}

export interface ActivityEvent extends DaemonEvent {
  issueTitle?: string;
}

export interface ActivityFeed {
  events: ActivityEvent[];
  total: number;
  hasMore: boolean;
}

export interface MetricsHistoryView {
  success_rate: number;
  avg_duration_s: number;
  throughput_per_hour: number;
  total_completed: number;
  total_failed: number;
  stage_durations: Record<string, number>;
  daily_counts: Array<{ date: string; completed: number; failed: number }>;
  dora_grades: DoraGradesSummary;
  economics?: FactoryEconomics;
}

export function buildIssueTitleMap(daemonState: Record<string, unknown> | null): Record<IssueRef, string> {
  const titleMap: Record<IssueRef, string> = {};
  if (!daemonState) return titleMap;
  const activeJobs = (daemonState.active_jobs as Array<Record<string, unknown>>) || [];
  for (const job of activeJobs) {
    const issue = (job.issue as IssueRef) || 0;
    const title = (job.title as string) || "";
    if (issue && title) titleMap[issue] = title;
  }
  return titleMap;
}

function initDailyMap(nowEpoch: number): Record<string, { completed: number; failed: number }> {
  const dailyMap: Record<string, { completed: number; failed: number }> = {};
  for (let i = 6; i >= 0; i--) {
    const key = new Date((nowEpoch - i * 86400) * 1000).toISOString().split("T")[0];
    dailyMap[key] = { completed: 0, failed: 0 };
  }
  return dailyMap;
}

function averageStageDurations(stageDurations: Record<string, number[]>): Record<string, number> {
  const avg: Record<string, number> = {};
  for (const [stage, durations] of Object.entries(stageDurations)) {
    avg[stage] = Math.round(durations.reduce((a, b) => a + b, 0) / durations.length);
  }
  return avg;
}

function aggregateMetricsEvents(events: readonly DaemonEvent[], nowEpoch: number) {
  let completed = 0;
  let failed = 0;
  let totalDuration = 0;
  let completedLast24h = 0;
  const oneDayAgo = nowEpoch - 86400;
  const stageDurations: Record<string, number[]> = {};
  const dailyMap = initDailyMap(nowEpoch);

  for (const e of events) {
    if (e.type === "pipeline.completed") {
      const ok = e.result === "success";
      if (ok) {
        completed++;
        totalDuration += e.duration_s || 0;
        if ((e.ts_epoch || 0) >= oneDayAgo) completedLast24h++;
      } else failed++;
      const bucket = dailyMap[(e.ts || "").split("T")[0]];
      if (bucket) bucket[ok ? "completed" : "failed"]++;
    }
    if (e.type === "stage.completed" && e.stage) {
      if (!stageDurations[e.stage]) stageDurations[e.stage] = [];
      stageDurations[e.stage].push(e.duration_s || 0);
    }
  }
  return { completed, failed, totalDuration, completedLast24h, stageDurations, dailyMap };
}

export function computeMetricsHistory(
  events: readonly DaemonEvent[],
  doraPeriodDays: number,
  todaySpentUsd: number,
  nowEpoch = Math.floor(Date.now() / 1000),
): MetricsHistoryView {
  const agg = aggregateMetricsEvents(events, nowEpoch);
  const total = agg.completed + agg.failed;
  const daily_counts = Object.entries(agg.dailyMap)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, counts]) => ({ date, ...counts }));
  return {
    success_rate: total > 0 ? Math.round((agg.completed / total) * 10000) / 100 : 0,
    avg_duration_s: agg.completed > 0 ? Math.round(agg.totalDuration / agg.completed) : 0,
    throughput_per_hour: Math.round((agg.completedLast24h / 24) * 100) / 100,
    total_completed: agg.completed,
    total_failed: agg.failed,
    stage_durations: averageStageDurations(agg.stageDurations),
    daily_counts,
    dora_grades: computeDoraGrades([...events], doraPeriodDays),
    economics: computeFactoryEconomics(events, todaySpentUsd),
  };
}

type Segment = TimelineEntry["segments"][number];

/** What an event says about the stage that was open until then, or null when it goes on. */
function endOfStage(e: DaemonEvent): Segment["status"] | null {
  if (/^stage\./.test(e.type)) return e.type === "stage.failed" ? "failed" : "complete";
  // The run is over, also when it was stopped in the middle of a stage.
  const over = e.type === "pipeline.completed" || (e.type === "daemon.reap" && e.result !== "waiting");
  if (!over) return e.type === "pipeline.started" ? "failed" : null;
  return e.result === "success" ? "complete" : "failed";
}

function buildSegmentsForIssue(evts: readonly DaemonEvent[]): TimelineEntry["segments"] {
  const segments: Segment[] = [];
  for (const e of evts) {
    const open = segments.at(-1);
    const status = endOfStage(e);
    if (open && open.end === null && status) {
      open.end = e.ts;
      open.status = open.status === "waiting" && status === "complete" ? "waiting" : status;
    }
    const next = { stage: e.stage || "", start: e.ts, end: null };
    if (e.type === "stage.started") segments.push({ ...next, status: "running" });
    else if (e.type === "stage.gate_waiting") segments.push({ ...next, status: "waiting" });
  }
  return segments;
}

export function computeTimeline(
  events: readonly DaemonEvent[],
  daemonState: Record<string, unknown> | null,
  rangeHours: number,
  nowEpoch = Math.floor(Date.now() / 1000),
): TimelineEntry[] {
  const cutoff = nowEpoch - rangeHours * 3600;
  const titleMap = buildIssueTitleMap(daemonState);
  const issueEvents: Record<IssueRef, DaemonEvent[]> = {};
  for (const e of events) {
    if (!e.issue || issueNumber(e.issue) <= 0 || (e.ts_epoch || 0) < cutoff) continue;
    if (!issueEvents[e.issue]) issueEvents[e.issue] = [];
    issueEvents[e.issue].push(e);
    if (e.type === "pipeline.completed" && !titleMap[e.issue]) {
      titleMap[e.issue] = (e.title as string) || "";
    }
  }
  const timeline: TimelineEntry[] = [];
  for (const [issueStr, evts] of Object.entries(issueEvents)) {
    const issue = parseIssueRef(issueStr);
    if (!issue) continue;
    const segments = buildSegmentsForIssue(evts);
    if (segments.length > 0) timeline.push({ issue, title: titleMap[issue] || "", segments });
  }
  return timeline;
}

export function computeActivityFeed(
  allEvents: readonly DaemonEvent[],
  daemonState: Record<string, unknown> | null,
  limit: number,
  offset: number,
  typeFilter: string,
  issueFilter: string,
): ActivityFeed {
  const titleMap = buildIssueTitleMap(daemonState);
  let filtered: readonly DaemonEvent[] = allEvents;
  if (typeFilter && typeFilter !== "all") {
    filtered = filtered.filter((e) => e.type === typeFilter || e.type.startsWith(`${typeFilter}.`));
  }
  if (issueFilter) {
    const wanted = parseIssueRef(issueFilter);
    // A number alone finds that issue in every repository.
    const nameOf = (issue: IssueRef) => (typeof wanted === "number" ? issueNumber(issue) : issue);
    if (wanted) filtered = filtered.filter((e) => e.issue && nameOf(e.issue) === wanted);
  }
  const reversed = [...filtered].reverse();
  const total = reversed.length;
  const enriched: ActivityEvent[] = reversed.slice(offset, offset + limit).map((e) => ({
    ...e,
    issueTitle: e.issue ? titleMap[e.issue] || "" : undefined,
  }));
  return { events: enriched, total, hasMore: offset + limit < total };
}
