import type { IssueRef } from "../../../shared/kernel/run-signals";
import type {
  DaemonStateSnapshot,
  DatabaseStatusRecord,
  DevelopersStatusRecord,
  HeartbeatRecord,
  TaskListRecord,
  TeamConfigRecord,
  TmuxWindowRecord,
  TrackerConfigRecord,
  WorktreePipelineMeta,
} from "./status-types";

export type ParseStatusResult =
  | { readonly ok: true; readonly mode: "help" | "json" | "human" }
  | { readonly ok: false; readonly error: string };

export function parseStatusArgs(args: readonly string[]): ParseStatusResult {
  let json = false;
  for (const arg of args) {
    if (arg === "--json") {
      json = true;
    } else if (arg === "--help" || arg === "-h") {
      return { ok: true, mode: "help" };
    } else {
      return { ok: false, error: `Unknown option: ${arg}` };
    }
  }
  return { ok: true, mode: json ? "json" : "human" };
}

/** ISO-8601 UTC timestamp without fractional seconds (`YYYY-MM-DDTHH:MM:SSZ`). */
export function formatIsoUtcSeconds(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function formatTimestampHuman(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ` +
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`
  );
}

export function formatElapsed(seconds: number): string {
  if (seconds < 0) return "0s";
  if (seconds >= 3600) {
    return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
  }
  if (seconds >= 60) {
    return `${Math.floor(seconds / 60)}m ${Math.floor(seconds % 60)}s`;
  }
  return `${Math.floor(seconds)}s`;
}

export function formatEventTime(iso: string | undefined): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

export function parseWorktreePipelineMeta(markdown: string): WorktreePipelineMeta {
  const field = (key: string): string | undefined => {
    const match = new RegExp(`^${key}:[ \\t]*(.*)$`, "m").exec(markdown);
    if (!match?.[1]) return undefined;
    const raw = match[1].trim();
    return raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
  };
  return {
    currentStage: field("current_stage"),
    stageDescription: field("current_stage_description"),
    stageProgress: field("stage_progress"),
    goal: field("goal"),
  };
}

export interface StatusJsonReport {
  readonly version: string;
  readonly timestamp: string;
  readonly tmux_windows: readonly TmuxWindowRecord[];
  readonly teams: readonly {
    readonly name: string;
    readonly members: number;
    readonly has_config: boolean;
  }[];
  readonly task_lists: readonly TaskListRecord[];
  readonly daemon: {
    readonly running: boolean;
    readonly pid: number | null;
    readonly started_at: string | null;
    readonly last_poll: string | null;
    readonly active_jobs: readonly Record<string, unknown>[];
    readonly queued: readonly IssueRef[];
    readonly recent_completions: readonly Record<string, unknown>[];
  } | null;
  readonly issue_tracker: TrackerConfigRecord | null;
  readonly heartbeats: readonly {
    readonly job_id: string;
    readonly stage: string;
    readonly timestamp: string | null;
    readonly iteration: number;
  }[];
  readonly remote_machines: readonly Readonly<Record<string, unknown>>[];
  readonly connected_developers: DevelopersStatusRecord | null;
  readonly database: DatabaseStatusRecord | null;
}

export function toDaemonJson(daemon: DaemonStateSnapshot | null): StatusJsonReport["daemon"] {
  if (!daemon) return null;
  return {
    running: daemon.running,
    pid: daemon.pid,
    started_at: daemon.started_at,
    last_poll: daemon.last_poll,
    active_jobs: [...daemon.active_jobs],
    queued: [...daemon.queued],
    recent_completions: [...daemon.recent_completions],
  };
}

export function toTeamsJson(teams: readonly TeamConfigRecord[]): StatusJsonReport["teams"] {
  return teams.map((t) => ({ name: t.name, members: t.members, has_config: t.has_config }));
}

export function toHeartbeatsJson(
  heartbeats: readonly HeartbeatRecord[],
): StatusJsonReport["heartbeats"] {
  return heartbeats.map((h) => ({
    job_id: h.job_id,
    stage: h.stage,
    timestamp: h.timestamp,
    iteration: h.iteration,
  }));
}
