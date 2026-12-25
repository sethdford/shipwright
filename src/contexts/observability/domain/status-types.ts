/** Domain value objects for `shipwright status`. */
import type { IssueRef } from "../../../shared/kernel/run-signals";

export interface TmuxWindowRecord {
  readonly session_window: string;
  readonly name: string;
  readonly panes: number;
  readonly active: boolean;
  readonly claude: boolean;
}

export interface TeamConfigRecord {
  readonly name: string;
  readonly members: number;
  readonly has_config: boolean;
  readonly memberNames?: readonly string[];
}

export interface TaskListRecord {
  readonly team: string;
  readonly total: number;
  readonly completed: number;
  readonly in_progress: number;
  readonly pending: number;
}

export interface DaemonJobRecord {
  readonly issue: number;
  /** Only where daemons of several repositories work next to each other. */
  readonly repo?: string;
  readonly pid?: number;
  readonly worktree?: string;
  /** The file with what the pipeline prints. */
  readonly log?: string;
  readonly title?: string;
  readonly goal?: string;
  readonly started_at?: string;
  readonly [key: string]: unknown;
}

export interface DaemonCompletionRecord {
  readonly issue: number;
  readonly repo?: string;
  readonly result: string;
  readonly duration?: string;
  readonly completed_at?: string;
  readonly [key: string]: unknown;
}

export interface DaemonStateSnapshot {
  readonly running: boolean;
  readonly pid: number | null;
  readonly started_at: string | null;
  readonly last_poll: string | null;
  readonly active_jobs: readonly DaemonJobRecord[];
  readonly queued: readonly IssueRef[];
  readonly recent_completions: readonly DaemonCompletionRecord[];
  /** By the name that `queued` has for the issue. */
  readonly titles?: Readonly<Record<string, string>>;
}

export interface WorktreePipelineMeta {
  readonly currentStage?: string;
  readonly stageDescription?: string;
  readonly stageProgress?: string;
  readonly goal?: string;
}

export interface StatusEventRecord {
  readonly ts?: string;
  readonly type: string;
  readonly issue?: string | number;
  readonly result?: string;
  readonly duration_s?: number;
  readonly stage?: string;
  readonly active?: number;
}

export interface HeartbeatRecord {
  readonly job_id: string;
  readonly stage: string;
  readonly timestamp: string | null;
  readonly iteration: number;
  readonly pid?: number | string | null;
  readonly alive?: boolean;
  readonly issue?: string | number | null;
  readonly last_activity?: string | null;
  readonly updated_at?: string | null;
  readonly memory_mb?: number;
}

export interface TrackerConfigRecord {
  readonly provider: string;
  readonly url: string | null;
}

export interface DevelopersStatusRecord {
  readonly reachable: boolean;
  readonly total_online: number;
  readonly developers: readonly Readonly<Record<string, unknown>>[];
}

export interface DatabaseStatusRecord {
  readonly schema_version: number;
  readonly wal_mode: string;
  readonly events: number;
  readonly runs: number;
  readonly costs: number;
  readonly size_bytes: number;
}
