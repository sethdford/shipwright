import type { IssueRef } from "./issue-ref.js";

type Event = Readonly<{ ts: string; type: string; issue?: IssueRef; [key: string]: unknown }>;

/** What went wrong in the runs of an issue, with what repaired it. */
export function failuresOf(events: readonly Event[], issue: IssueRef): readonly object[] {
  const runs = new Set(events.filter((e) => e.issue === issue && e.run_id).map((e) => e.run_id));
  const lessons = events.filter((e) => e.type === "learning.run-lesson" && runs.has(e.runId));
  const fixes = new Map(lessons.filter((e) => e.kind === "repair").map((e) => [e.signature, e.fix]));
  const met = lessons
    .filter((e) => e.kind === "failure" && e.symptom)
    .map((e) => ({ type: e.stage || "check", description: e.symptom, fix: fixes.get(e.signature), at: e.ts }));
  const stopped = events
    .filter((e) => e.issue === issue && e.type.includes("failed"))
    .map((e) => ({ ...e, type: e.stage || e.type }));
  return [...met, ...stopped];
}

/** Why the runs of an issue went the way they did, as they wrote it down, the oldest first. */
export function reasonsOf(
  events: readonly Event[],
  issue: IssueRef,
  routing: readonly Record<string, unknown>[] = [],
): readonly object[] {
  const told = events
    .filter((e) => e.issue === issue && typeof e.reason === "string" && e.reason)
    .map((e) => ({ stage: String(e.stage || e.type), content: String(e.reason), at: e.ts }));
  return [...routing.flatMap((r) => routeReason(r, issue)), ...told].sort((a, b) => (a.at < b.at ? -1 : 1));
}

/** Why the router gave a run its size. */
function routeReason(record: Record<string, unknown>, issue: IssueRef) {
  const ours = record.issue === issue || `${String(record.repo).toLowerCase()}#${record.issue}` === issue;
  if (record.kind !== "decision" || !ours) return [];
  const { tier, reasons } = (record.difficulty ?? {}) as { tier?: string; reasons?: string[] };
  const why = [...(reasons ?? []), ...((record.adjustments as string[] | undefined) ?? [])].join("; ");
  return [{ stage: "routing", content: `${tier ?? "unknown"} work: ${why || "no special signs"}`, at: String(record.at) }];
}

/** What the daemon decided about runs that failed. */
export function decisionsIn(events: readonly Event[]): readonly object[] {
  return events
    .filter((e) => e.type === "daemon.reap" && typeof e.decision === "string" && e.decision)
    .map((e) => ({ ts: e.ts, action: "After a failed run", outcome: e.decision, issue: e.issue }));
}
