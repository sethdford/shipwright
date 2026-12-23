import { endMark } from "../../../shared/kernel/run-summary";
import { type DaemonMetricsReport, formatDuration } from "./daemon-metrics";
import type { PatrolSummary } from "./daemon-patrol";

export interface DaemonActiveJobView {
  readonly issue: number;
  readonly title: string;
  readonly startedAt: string;
  readonly ageSecs?: number;
}

export interface DaemonCompletedJobView {
  readonly issue: number;
  readonly result: string;
  readonly duration: string;
}

/** A daemon held by Claude's session/usage limit: paused until the reset, or stopped for good. */
export interface DaemonUsageLimitView {
  readonly state: "paused_usage_limit" | "stopped_usage_limit";
  readonly hitCount: number;
  readonly maxResumes: number;
  readonly pausedSince: string;
  readonly resumeAt: string | null;
  readonly snippet: string;
}

export interface DaemonStatusView {
  readonly running: boolean;
  readonly pid: number | null;
  readonly stalePid: boolean;
  readonly maxParallel: number;
  readonly hasState: boolean;
  readonly startedAt: string;
  readonly lastPoll: string;
  /** Why a running daemon takes no new issues; null when it does. */
  readonly hold: string | null;
  /** Set while a running daemon is held by Claude's usage limit. */
  readonly usageLimit?: DaemonUsageLimitView | null;
  readonly activeJobs: readonly DaemonActiveJobView[];
  readonly queued: readonly number[];
  readonly completed: readonly DaemonCompletedJobView[];
}

export interface TriageRowView {
  readonly score: number;
  readonly issue: number;
  readonly title: string;
  readonly template: string;
  readonly labels: string;
}

export function renderDaemonHelp(version: string, watchLabel: string): string {
  return [
    `shipwright daemon v${version} — Autonomous GitHub Issue Watcher`,
    "",
    "USAGE",
    "  shipwright daemon <command> [options]",
    "",
    "COMMANDS",
    "  start    [--config path] [--detach]   Start the issue watcher",
    "  stop                                  Graceful shutdown via signal & PID",
    "  status                                Show active pipelines and queue",
    "  init                                  Generate default daemon-config.json",
    "  logs     [--follow]                   Tail daemon activity log",
    "  metrics  [--period N] [--json]        DORA/DX metrics dashboard",
    "  triage                                Show issue triage scores and priority",
    "  patrol   [--once] [--dry-run]         Run proactive codebase patrol",
    "",
    "OPTIONS",
    "  --config <path>   Path to daemon-config.json (default: .claude/daemon-config.json)",
    "  --detach, -d      Run in a detached tmux session",
    "  --follow, -f      Follow log output (with logs command)",
    "  --no-github       Disable GitHub API calls (dry-run mode)",
    "  --once            Run one cycle and exit (start, patrol)",
    "  --json            Output structured JSON (metrics, status, triage)",
    "",
    `Watching label: ${watchLabel}`,
  ].join("\n");
}

function daemonMark(s: DaemonStatusView): string {
  if (s.running && s.pid !== null) return `  ● Running (PID: ${s.pid})`;
  return s.stalePid ? "  ● Stopped (stale PID file)" : "  ● Stopped";
}

function usageLimitLines(u: DaemonUsageLimitView): readonly string[] {
  const hits = `hit ${u.hitCount}/${u.maxResumes} (usage_limit_max_resumes)`;
  const when =
    u.state === "paused_usage_limit"
      ? `resumes ${u.resumeAt ?? "after a backoff"}`
      : "not taking new issues until the daemon restarts";
  return [
    `  ⏸ ${u.state} since ${u.pausedSince}: Claude usage limit ${hits}, ${when}`,
    ...(u.snippet ? [`    Claude said: ${u.snippet}`] : []),
  ];
}

const listOrNone = (rows: readonly string[]): readonly string[] =>
  (rows.length === 0 ? ["None"] : rows).map((row) => `    ${row}`);

export function renderDaemonStatus(s: DaemonStatusView): string {
  const head = ["━━━ Daemon Status ━━━", "", daemonMark(s)];
  if (!s.hasState) return [...head, "", "  No state found. Start the daemon first."].join("\n");
  const jobs = s.activeJobs.map((j) => {
    const age = j.ageSecs !== undefined ? ` (${formatDuration(j.ageSecs)})` : "";
    return `#${j.issue}  ${j.title}${age}`;
  });
  const ended = s.completed.slice(-10).reverse();
  return [
    ...head,
    `  Started:   ${s.startedAt}`,
    `  Last poll: ${s.lastPoll}`,
    ...(s.hold ? [`  ⚠ ${s.hold}`] : []),
    ...(s.usageLimit ? usageLimitLines(s.usageLimit) : []),
    "",
    `  Active Jobs (${s.activeJobs.length}/${s.maxParallel})`,
    ...listOrNone(jobs),
    "",
    `  Queued (${s.queued.length})`,
    ...listOrNone(s.queued.map((q) => `#${q}`)),
    "",
    `  Recently Completed (${s.completed.length})`,
    ...listOrNone(
      ended.map((c) => `${endMark(c.result)} #${c.issue}  ${c.result}  (${c.duration})`),
    ),
  ].join("\n");
}

function renderMetricsTail(m: DaemonMetricsReport): string[] {
  const stages =
    m.stage_timings.length > 0
      ? [
          "  STAGE TIMINGS (avg)",
          ...m.stage_timings.map((st) => `    ${st.stage.padEnd(20)} ${formatDuration(st.avg)}`),
          "",
        ]
      : [];
  const rate =
    m.autonomy.daemon_reaps > 0
      ? [
          `    Success rate        ${m.autonomy.autonomy_pct}%  (${m.autonomy.daemon_success}/${m.autonomy.daemon_reaps})`,
        ]
      : [];
  return [
    ...stages,
    "  AUTONOMY",
    `    Daemon-spawned      ${m.autonomy.daemon_spawns} pipeline(s)`,
    ...rate,
    "",
    "  PATROL",
    `    Patrols run         ${m.patrol.patrols_run}`,
    `    Findings            ${m.patrol.findings}`,
    `    Issues created      ${m.patrol.issues_created}`,
    `    Auto-resolved       ${m.patrol.auto_resolved}`,
    "",
    "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━",
  ];
}

export function renderMetricsHuman(m: DaemonMetricsReport, nowIso: string): string {
  const firstPass =
    m.first_pass_total > 0
      ? `${m.effectiveness.first_pass_pct}%  (${m.first_pass_success}/${m.first_pass_total})`
      : "no finished run yet";
  return [
    "",
    "━━━ Autonomous Team Metrics ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━",
    `  Period: last ${m.period}    ${nowIso}`,
    "",
    "  DORA FOUR KEYS",
    `    Deploy Frequency    ${m.dora.deploy_frequency.value} PRs/week          ${m.dora.deploy_frequency.grade}`,
    `    Cycle Time (median) ${formatDuration(m.dora.cycle_time.median_s)}              ${m.dora.cycle_time.grade}`,
    `    Change Failure      ${m.dora.change_failure_rate.pct}%  (${m.throughput.failures}/${m.throughput.pipelines_completed})             ${m.dora.change_failure_rate.grade}`,
    `    MTTR                ${formatDuration(m.dora.mttr.avg_s)}              ${m.dora.mttr.grade}`,
    "",
    "  EFFECTIVENESS",
    `    First-pass quality  ${firstPass}`,
    `    Rounds per issue    ${m.effectiveness.avg_compound_cycles}`,
    "",
    "  THROUGHPUT",
    `    Issues processed    ${m.throughput.issues_processed}`,
    `    Pipelines completed ${m.throughput.pipelines_completed}  (${m.throughput.successes} passed, ${m.throughput.failures} failed)`,
    "",
    ...renderMetricsTail(m),
  ].join("\n");
}

export function renderTriageTable(rows: readonly TriageRowView[], watchLabel: string): string {
  const lines = ["━━━ Issue Triage Scores ━━━", ""];
  if (rows.length === 0) {
    lines.push(`  No open issues with label '${watchLabel}'`);
    return lines.join("\n");
  }
  lines.push(
    `  ${"Score".padEnd(6)}  ${"Issue".padEnd(7)}  ${"Title".padEnd(45)}  ${"Template".padEnd(12)}  Labels`,
    `  ${"─".repeat(90)}`,
  );
  for (const r of rows) {
    const title = r.title.length > 42 ? `${r.title.slice(0, 39)}...` : r.title;
    lines.push(
      `  ${String(r.score).padEnd(6)}  #${String(r.issue).padEnd(6)}  ${title.padEnd(45)}  ${r.template.padEnd(12)}  ${r.labels}`,
    );
  }
  lines.push("", `  ${rows.length} issue(s) scored  |  Higher score = higher processing priority`);
  return lines.join("\n");
}

export function renderPatrolSummary(summary: PatrolSummary): string {
  const lines = ["━━━ Patrol Summary ━━━"];
  for (const f of summary.findings) lines.push(`  ● [${f.check}] ${f.title}`);
  lines.push(
    `  Findings:       ${summary.findings.length}`,
    `  Issues created: ${summary.issuesCreated}`,
  );
  if (summary.dryRun) lines.push("  (dry run — no issues were created)");
  return lines.join("\n");
}
