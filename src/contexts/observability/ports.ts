import type { RunEvent } from "../../shared/kernel/run-history";
import type { ActivityEvent } from "./domain/activity";
import type { DoraEvent } from "./domain/dora";
import type { PsPane } from "./domain/ps";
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
} from "./domain/status-types";
import type { BudgetConfigRecord } from "./domain/vitals";

/** Ports for the `observability` bounded context (`activity`, `dora`, `logs`, `ps`, `status`, `vitals`). */

export interface ActivityStore {
  hasEventsSource(): Promise<boolean>;
  readEvents(): Promise<readonly ActivityEvent[]>;
  watchEvents(onEvent: (event: ActivityEvent) => void): Promise<void>;
  now(): Date;
}

export interface DoraStore {
  hasEventsSource(): Promise<boolean>;
  readEvents(): Promise<readonly DoraEvent[]>;
  now(): Date;
}

export interface PsStore {
  listPanes(): Promise<readonly PsPane[]>;
  now(): Date;
}

export interface TmuxPaneInfo {
  readonly sessionWindow: string;
  readonly windowName: string;
  readonly paneId: string;
  readonly paneTitle: string;
}

export interface LogFileInfo {
  readonly name: string;
  readonly path: string;
  readonly mtimeMs: number;
}

export interface LogTeamSummary {
  readonly name: string;
  readonly files: readonly LogFileInfo[];
}

export interface LogsStore {
  readonly logsDir: string;
  logsDirExists(): Promise<boolean>;
  listTeamDirs(): Promise<readonly LogTeamSummary[]>;
  findTeamDir(
    team: string,
  ): Promise<{ readonly name: string; readonly files: readonly LogFileInfo[] } | null>;
  readFile(path: string): Promise<string>;
  writeCapturedLog(teamDirName: string, fileName: string, content: string): Promise<void>;
  listTmuxPanes(): Promise<readonly TmuxPaneInfo[]>;
  captureTmuxPane(paneId: string): Promise<string | null>;
  followFile(path: string): Promise<void>;
  now(): Date;
}

export interface StatusReader {
  listTmuxWindows(): Promise<readonly TmuxWindowRecord[]>;
  listTeams(): Promise<readonly TeamConfigRecord[]>;
  listTaskLists(): Promise<readonly TaskListRecord[]>;
  readDaemonState(): Promise<DaemonStateSnapshot | null>;
  readWorktreePipelineState(worktreePath: string): Promise<WorktreePipelineMeta | null>;
  readRecentEvents(): Promise<readonly StatusEventRecord[]>;
  readTrackerConfig(): Promise<TrackerConfigRecord | null>;
  listHeartbeats(): Promise<readonly HeartbeatRecord[]>;
  listRemoteMachines(): Promise<readonly Readonly<Record<string, unknown>>[]>;
  readConnectedDevelopers(mode: "json" | "human"): Promise<{
    readonly status: DevelopersStatusRecord | null;
    readonly dashboardUrl: string;
    readonly curlAvailable: boolean;
  }>;
  readDatabaseStatus(): Promise<DatabaseStatusRecord | null>;
  now(): Date;
}

export interface VitalsStore {
  readonly defaultStateFile: string;
  readonly defaultArtifactsDir: string;
  readPipelineState(stateFile: string): Promise<string | null>;
  readRunEvents(): Promise<readonly RunEvent[]>;
  /** The same text for two errors that differ only in numbers, paths or ids. */
  errorSignature(error: string): string;
  readErrorStats(
    errorLogPath: string,
  ): Promise<{ readonly total: number; readonly unique: number }>;
  readBudgetConfig(): Promise<BudgetConfigRecord | null>;
  readTodaySpendUsd(todayEpochSec: number): Promise<number>;
  readAverageStageCostUsd(): Promise<number>;
  now(): Date;
}

import type { OtelStore } from "./application/otel";
import type { TraceStore } from "./application/trace";

export interface ObservabilityPorts {
  readonly activity: ActivityStore;
  readonly dora: DoraStore;
  readonly logs: LogsStore;
  readonly ps: PsStore;
  readonly status: StatusReader;
  readonly vitals: VitalsStore;
  readonly trace?: TraceStore;
  readonly otel?: OtelStore;
}
