/**
 * End-to-end traceability domain (`shipwright trace`: Issue -> Commit -> PR -> Deploy).
 * Pure domain (F1): no I/O or Node/Bun built-ins.
 */
import { endsRun, type RunEvent } from "../../../shared/kernel/run-history";
import { type RunSummary, summarizeRuns } from "../../../shared/kernel/run-summary";

export type TraceEventRecord = RunEvent;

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

export type TraceRunSummary = RunSummary;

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

/** Every run that belongs to an issue, newest first. */
export function summarizeTraceRuns(
  events: readonly TraceEventRecord[],
): readonly TraceRunSummary[] {
  return summarizeRuns(events)
    .filter((run) => run.issue !== undefined)
    .reverse();
}

/** The pull requests that GitHub knows, and those that only the run history names. */
export function linkedPullRequests(
  fromGithub: readonly TracePrMeta[],
  events: readonly TraceEventRecord[],
): readonly TracePrMeta[] {
  const known = new Set(fromGithub.map((pr) => pr.url));
  const merged = new Set(
    summarizeRuns(events)
      .filter((run) => run.merged)
      .map((run) => run.prUrl),
  );
  const urls = new Set(events.map((e) => e.pr_url).filter((url) => url && !known.has(url)));
  const fromRuns = [...urls].map((url) => ({
    number: Number(url?.split("/").at(-1)),
    url,
    state: merged.has(url) ? "MERGED" : "OPEN",
  }));
  return [...fromGithub, ...fromRuns];
}

export function filterEventsForIssue(
  events: readonly TraceEventRecord[],
  issueNumber: string,
): readonly TraceEventRecord[] {
  const clean = issueNumber.replace(/^#/, "");
  return events.filter((e) => String(e.issue ?? "").replace(/^#/, "") === clean);
}

function renderTraceEvent(ev: TraceEventRecord): string {
  const dur = ev.duration_s ?? ev.duration_seconds ?? ev.duration_secs;
  const took = dur === undefined ? "" : ` (${dur}s)`;
  const result = endsRun(ev) && ev.result ? ` result=${ev.result}` : "";
  return `  - ${ev.ts} ${ev.type} stage=${ev.stage ?? "-"}${result}${took}`;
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
      lines.push(renderTraceEvent(ev));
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
      `  #${(r.issue ?? "").padEnd(6)} ${r.id.padEnd(22)} ${r.status.padEnd(8)} stage=${r.lastStage ?? "-"} (${r.durationS}s)`,
    );
  }
  return lines.join("\n");
}
