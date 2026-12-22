/**
 * End-to-end traceability domain (`shipwright trace`: Issue -> Commit -> PR -> Deploy).
 * Pure domain (F1): no I/O or Node/Bun built-ins.
 */

export interface TraceEventRecord {
  readonly ts?: string;
  readonly type?: string;
  readonly issue?: number | string;
  readonly job_id?: string;
  readonly stage?: string;
  readonly status?: string;
  readonly duration_seconds?: number;
  readonly duration_secs?: number;
  readonly commit?: string;
  readonly pr?: number | string;
}

export interface TraceIssueMeta {
  readonly number: string;
  readonly title: string;
  readonly state: string;
  readonly url?: string;
  readonly createdAt?: string;
  readonly closedAt?: string | null;
}

export interface TracePrMeta {
  readonly number?: number;
  readonly title?: string;
  readonly state?: string;
  readonly url?: string;
}

export interface TraceBundle {
  readonly issue: TraceIssueMeta;
  readonly events: readonly TraceEventRecord[];
  readonly commits: readonly string[];
  readonly pullRequests: readonly TracePrMeta[];
  readonly deployments: readonly TraceEventRecord[];
}

export interface TraceRunSummary {
  readonly issue: string;
  readonly jobId: string;
  readonly status: string;
  readonly lastStage: string;
  readonly durationSecs: number;
  readonly lastTs: string;
}

export function renderTraceHelp(): string {
  return [
    "shipwright trace — End-to-end traceability (Issue -> Commit -> PR -> Deploy)",
    "",
    "USAGE:",
    "  shipwright trace <command> [args]",
    "",
    "COMMANDS:",
    "  show <issue>          Show complete lifecycle trace for an issue",
    "  list [--limit N]      List recent traced pipeline runs",
    "  search --commit <sha> Find issue/PR/pipeline trace for a commit SHA",
    "  export <issue>        Export full traceability graph as JSON",
    "  help                  Show this help message",
  ].join("\n");
}

function nextStatus(ev: TraceEventRecord, prev: TraceRunSummary | undefined) {
  if (ev.type === "pipeline_complete" || ev.type === "pipeline.completed") return "completed";
  if (ev.type === "pipeline_failed") return "failed";
  return prev?.status ?? "running";
}

export function summarizeTraceRuns(
  events: readonly TraceEventRecord[],
): readonly TraceRunSummary[] {
  const byKey = new Map<string, TraceRunSummary>();
  for (const ev of events) {
    if (ev.issue === undefined || ev.issue === null) continue;
    const issue = String(ev.issue);
    const jobId = ev.job_id ?? `issue-${issue}`;
    const prev = byKey.get(jobId);
    const dur = ev.duration_secs ?? ev.duration_seconds ?? prev?.durationSecs ?? 0;
    const status = ev.status ?? nextStatus(ev, prev);
    byKey.set(jobId, {
      issue,
      jobId,
      status,
      lastStage: ev.stage ?? prev?.lastStage ?? "intake",
      durationSecs: dur,
      lastTs: ev.ts ?? prev?.lastTs ?? "",
    });
  }
  return [...byKey.values()].sort((a, b) => b.lastTs.localeCompare(a.lastTs));
}

export function filterEventsForIssue(
  events: readonly TraceEventRecord[],
  issueNumber: string,
): readonly TraceEventRecord[] {
  const clean = issueNumber.replace(/^#/, "");
  return events.filter((e) => String(e.issue ?? "").replace(/^#/, "") === clean);
}

export function renderTraceShow(bundle: TraceBundle): string {
  const lines = [
    `Trace for Issue #${bundle.issue.number}`,
    "",
    "ISSUE",
    `  Title:  ${bundle.issue.title}`,
    `  State:  ${bundle.issue.state}`,
    ...(bundle.issue.url ? [`  URL:    ${bundle.issue.url}`] : []),
    "",
    "PIPELINE",
  ];
  if (bundle.events.length === 0) {
    lines.push("  No pipeline events recorded.");
  } else {
    for (const ev of bundle.events) {
      const dur = ev.duration_seconds ?? ev.duration_secs;
      const took = dur !== undefined ? ` (${dur}s)` : "";
      lines.push(`  - ${ev.ts ?? ""} ${ev.type ?? "event"} stage=${ev.stage ?? "-"}${took}`);
    }
  }
  lines.push("", "PULL REQUEST");
  if (bundle.pullRequests.length === 0) {
    lines.push("  No linked pull requests found.");
  } else {
    for (const pr of bundle.pullRequests) {
      lines.push(`  - #${pr.number ?? "?"} [${pr.state ?? "OPEN"}] ${pr.title ?? ""}`);
    }
  }
  lines.push("", "DEPLOYMENT");
  if (bundle.deployments.length === 0) {
    lines.push("  No deployment events recorded.");
  } else {
    for (const dep of bundle.deployments) {
      lines.push(`  - ${dep.ts ?? ""} ${dep.type ?? "deploy"} status=${dep.status ?? "unknown"}`);
    }
  }
  return lines.join("\n");
}

export function renderTraceList(runs: readonly TraceRunSummary[]): string {
  const lines = ["Recent pipeline runs:"];
  if (runs.length === 0) {
    lines.push("  No pipeline runs found.");
    return lines.join("\n");
  }
  for (const r of runs) {
    lines.push(
      `  #${r.issue.padEnd(6)} ${r.jobId.padEnd(14)} ${r.status.padEnd(10)} stage=${r.lastStage} (${r.durationSecs}s)`,
    );
  }
  return lines.join("\n");
}
