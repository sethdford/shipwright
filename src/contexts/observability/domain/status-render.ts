import { endMark } from "../../../shared/kernel/run-summary";
import { formatElapsed, formatEventTime, formatTimestampHuman } from "./status";
import type {
  DaemonStateSnapshot,
  DatabaseStatusRecord,
  DevelopersStatusRecord,
  HeartbeatRecord,
  StatusEventRecord,
  TaskListRecord,
  TeamConfigRecord,
  TmuxWindowRecord,
  TrackerConfigRecord,
  WorktreePipelineMeta,
} from "./status-types";

/** `acme/calc#5` where several repositories are at work, else `#5`. */
const issueName = ({ issue, repo }: { readonly issue?: unknown; readonly repo?: unknown }) =>
  `${repo ?? ""}#${issue ?? ""}`;

const RULE = "  ──────────────────────────────────────────";

export interface HumanStatusData {
  readonly now: Date;
  readonly tmuxWindows: readonly TmuxWindowRecord[];
  readonly teams: readonly TeamConfigRecord[];
  readonly taskLists: readonly TaskListRecord[];
  readonly daemon: DaemonStateSnapshot | null;
  readonly worktreeMeta: ReadonlyMap<number, WorktreePipelineMeta>;
  readonly events: readonly StatusEventRecord[];
  readonly tracker: TrackerConfigRecord | null;
  readonly heartbeats: readonly HeartbeatRecord[];
  readonly machines: readonly Readonly<Record<string, unknown>>[];
  readonly database: DatabaseStatusRecord | null;
  readonly developers: {
    readonly status: DevelopersStatusRecord | null;
    readonly dashboardUrl: string;
    readonly curlAvailable: boolean;
  };
}

function renderTmuxSection(windows: readonly TmuxWindowRecord[]): string[] {
  const lines = ["  TMUX WINDOWS", RULE];
  const claude = windows.filter((w) => w.claude);
  if (claude.length === 0) {
    lines.push("  No Claude team windows found.", "  Start one with: shipwright session <name>");
    return lines;
  }
  for (const w of claude) {
    const label = w.active ? "active" : "idle";
    lines.push(`  ● ${w.name}  ${w.session_window}  panes:${w.panes}  ${label}`);
  }
  return lines;
}

function renderTeamsSection(teams: readonly TeamConfigRecord[]): string[] {
  const lines = ["", "  TEAM CONFIGS  ~/.claude/teams/", RULE];
  if (teams.length === 0) {
    lines.push("  No team configs found.");
    return lines;
  }
  for (const t of teams) {
    if (!t.has_config) {
      lines.push(`  ● ${t.name}  (no config — possibly orphaned)`);
      continue;
    }
    lines.push(`  ● ${t.name}  members:${t.members}`);
    if (t.memberNames && t.memberNames.length > 0) {
      lines.push(`    └─ ${t.memberNames.join(", ")}`);
    }
  }
  return lines;
}

function renderTasksSection(tasks: readonly TaskListRecord[]): string[] {
  const lines = ["", "  TASK LISTS  ~/.claude/tasks/", RULE];
  if (tasks.length === 0) {
    lines.push("  No task lists found.");
    return lines;
  }
  for (const t of tasks) {
    if (t.total <= 0) {
      lines.push(`  ● ${t.team}  (no tasks)`);
      continue;
    }
    const pct = Math.floor((t.completed * 100) / t.total);
    const filled = Math.floor((pct * 20) / 100);
    const bar = `${"█".repeat(filled)}${"░".repeat(20 - filled)}`;
    lines.push(`  ● ${t.team}  ${bar} ${pct}%  (${t.completed}/${t.total} done)`);
    const parts: string[] = [];
    if (t.in_progress > 0) parts.push(`${t.in_progress} active`);
    if (t.pending > 0) parts.push(`${t.pending} pending`);
    if (t.completed > 0) parts.push(`${t.completed} done`);
    if (parts.length > 0) lines.push(`    └─ ${parts.join("  ")}`);
  }
  return lines;
}

function renderActiveJob(
  job: DaemonStateSnapshot["active_jobs"][number],
  titles: Readonly<Record<string, string>> | undefined,
  meta: WorktreePipelineMeta | undefined,
  nowMs: number,
): string[] {
  const title = job.title || titles?.[String(job.issue)] || "";
  const lines = [`    ${issueName(job)}  ${title}`];
  const goal = job.goal || meta?.goal;
  if (goal && goal !== title) lines.push(`           Delivering: ${goal}`);
  if (meta?.currentStage) {
    const desc = meta.stageDescription ? ` — ${meta.stageDescription}` : "";
    lines.push(`           ${meta.currentStage}${desc}`);
  }
  if (meta?.stageProgress) lines.push(`           ${meta.stageProgress}`);
  if (job.started_at) {
    const startMs = Date.parse(job.started_at);
    if (!Number.isNaN(startMs)) {
      lines.push(`           Elapsed: ${formatElapsed((nowMs - startMs) / 1000)}`);
    }
  }
  return lines;
}

function renderDaemonEvent(evt: StatusEventRecord): string | null {
  const time = formatEventTime(evt.ts);
  switch (evt.type) {
    case "daemon.spawn":
      return `    ${time}  ↳ Spawned pipeline for ${issueName(evt)}`;
    case "daemon.reap": {
      const dur = evt.duration_s && evt.duration_s > 0 ? ` (${formatElapsed(evt.duration_s)})` : "";
      const ended = evt.result === "success" ? "completed" : "failed";
      const outcome = evt.result === "waiting" ? "waits for approval" : ended;
      return `    ${time}  ● ${issueName(evt)} ${outcome}${dur}`;
    }
    case "stage.started":
      return `    ${time}  ● ${issueName(evt)} started ${evt.stage ?? ""}`;
    case "stage.completed":
      return `    ${time}  ● ${issueName(evt)} completed ${evt.stage ?? ""}`;
    case "daemon.poll":
      return `    ${time}  ⟳ Polled — ${evt.issues_found ?? 0} issue(s) found`;
    default:
      return null;
  }
}

function renderDaemonLists(
  daemon: DaemonStateSnapshot,
  worktreeMeta: ReadonlyMap<number, WorktreePipelineMeta>,
  events: readonly StatusEventRecord[],
  nowMs: number,
): string[] {
  const lines: string[] = [];
  if (daemon.active_jobs.length > 0) {
    lines.push("", `  Active Jobs (${daemon.active_jobs.length})`);
    for (const job of daemon.active_jobs) {
      lines.push(...renderActiveJob(job, daemon.titles, worktreeMeta.get(job.issue), nowMs));
    }
  }
  if (daemon.queued.length > 0) {
    lines.push("", `  Queued (${daemon.queued.length})`);
    for (const q of daemon.queued) {
      const title = daemon.titles?.[String(q)];
      const suffix = title ? `  ${title}` : "";
      lines.push(`    #${q}${suffix}`);
    }
  }
  if (daemon.recent_completions.length > 0) {
    lines.push("", "  Recent Completions");
    for (const c of daemon.recent_completions.slice(0, 5)) {
      lines.push(`    ${endMark(c.result)} ${issueName(c)}  ${c.result}  (${c.duration ?? "—"})`);
    }
  }
  const eventLines = events.map(renderDaemonEvent).filter((l): l is string => l !== null);
  if (eventLines.length > 0) lines.push("", "  Recent Activity", ...eventLines);
  return lines;
}

function renderDaemonSection(
  daemon: DaemonStateSnapshot | null,
  worktreeMeta: ReadonlyMap<number, WorktreePipelineMeta>,
  events: readonly StatusEventRecord[],
  nowMs: number,
): string[] {
  if (!daemon) return [];
  const hasActivity =
    daemon.running ||
    daemon.active_jobs.length > 0 ||
    daemon.queued.length > 0 ||
    daemon.recent_completions.length > 0;
  if (!hasActivity) return [];
  const lines = ["", "  DAEMON PIPELINES  ~/.shipwright/", RULE];
  if (daemon.running) {
    const startMs = daemon.started_at ? Date.parse(daemon.started_at) : Number.NaN;
    const up = Number.isNaN(startMs) ? "?" : formatElapsed((nowMs - startMs) / 1000);
    lines.push(
      `  ● Running  PID:${daemon.pid ?? ""}  up:${up}  poll:${daemon.last_poll ?? "never"}`,
    );
  } else {
    lines.push("  ● Stopped");
  }
  return [...lines, ...renderDaemonLists(daemon, worktreeMeta, events, nowMs)];
}

function renderHeartbeatsSection(heartbeats: readonly HeartbeatRecord[]): string[] {
  if (heartbeats.length === 0) return [];
  const lines = ["", `  AGENT HEARTBEATS  (${heartbeats.length} active)`, RULE];
  for (const hb of heartbeats) {
    lines.push(`  ● ${hb.job_id}  pid:${hb.pid ?? ""}`);
    const detail = [
      hb.issue ? `#${hb.issue}` : "",
      hb.stage || "",
      hb.iteration ? `iter:${hb.iteration}` : "",
      hb.memory_mb && hb.memory_mb > 0 ? `${hb.memory_mb}MB` : "",
    ].filter(Boolean);
    if (detail.length > 0) lines.push(`    ${detail.join("  ")}`);
  }
  return lines;
}

function renderOptionalSections(data: HumanStatusData): string[] {
  const lines: string[] = [];
  if (data.tracker) {
    lines.push("", "  ISSUE TRACKER", RULE);
    if (data.tracker.provider === "linear") {
      lines.push("  ● Linear  (run shipwright linear status for details)");
    } else if (data.tracker.provider === "jira") {
      lines.push(`  ● Jira  ${data.tracker.url ?? ""}  (run shipwright jira status for details)`);
    }
  }
  lines.push(...renderHeartbeatsSection(data.heartbeats));
  if (data.machines.length > 0) {
    lines.push("", `  REMOTE MACHINES  (${data.machines.length} registered)`, RULE);
    for (const m of data.machines) {
      lines.push(
        `  ● ${String(m.name ?? "")}  ${String(m.host ?? "")}  cores:${String(m.cores ?? "?")} mem:${String(m.memory_gb ?? "?")}GB workers:${String(m.max_workers ?? "?")}`,
      );
    }
  }
  if (data.database) {
    const db = data.database;
    const mb = (db.size_bytes / 1048576).toFixed(1);
    lines.push(
      "",
      "  DATABASE  ~/.shipwright/shipwright.db",
      RULE,
      `  ● SQLite  v${db.schema_version} WAL=${db.wal_mode} ${mb}MB`,
      `    events:${db.events}  runs:${db.runs}  costs:${db.costs}`,
    );
  }
  return lines;
}

function renderDevelopersSection(devs: HumanStatusData["developers"]): string[] {
  if (!devs.curlAvailable) return [];
  const lines = ["", "  CONNECTED DEVELOPERS", RULE];
  if (!devs.status?.reachable) {
    lines.push(`  Dashboard not reachable (${devs.dashboardUrl})`);
    return lines;
  }
  const list = devs.status.developers;
  if (list.length === 0) {
    lines.push("  No developers connected");
    return lines;
  }
  for (const d of list) {
    const id = String(d.developer_id ?? d.id ?? "?");
    const machine = String(d.machine_name ?? d.machine ?? "?");
    const status = String(d.status ?? "offline");
    const active = Array.isArray(d.active_jobs) ? d.active_jobs.length : Number(d.active_jobs ?? 0);
    const queued = Array.isArray(d.queued) ? d.queued.length : Number(d.queued ?? 0);
    lines.push(`  ● ${id}  ${machine}  ${status}  active:${active} queued:${queued}`);
  }
  lines.push(RULE, `  Total online: ${devs.status.total_online} / ${list.length}`);
  return lines;
}

export function renderStatusHuman(data: HumanStatusData): string {
  const lines = [
    "",
    "  Shipwright — Status Dashboard",
    `  ${formatTimestampHuman(data.now)}`,
    "  ══════════════════════════════════════════",
    "",
    ...renderTmuxSection(data.tmuxWindows),
    ...renderTeamsSection(data.teams),
    ...renderTasksSection(data.taskLists),
    ...renderDaemonSection(data.daemon, data.worktreeMeta, data.events, data.now.getTime()),
    ...renderOptionalSections(data),
    ...renderDevelopersSection(data.developers),
  ];
  const active =
    data.tmuxWindows.some((w) => w.claude) ||
    data.teams.length > 0 ||
    data.taskLists.length > 0 ||
    data.daemon !== null ||
    data.heartbeats.length > 0;
  lines.push(
    "",
    RULE,
    active
      ? "  Clean up: shipwright cleanup  |  New session: shipwright session <name>"
      : "  No active teams. Start one: shipwright session <name>",
    "",
  );
  return lines.join("\n");
}
