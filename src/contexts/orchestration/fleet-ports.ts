/** Port definitions for `shipwright fleet`. */
import type { RunEvent } from "../../shared/kernel/run-history";

export interface FleetIO {
  out(text: string): void;
  err(text: string): void;
}

export interface FleetDaemonSnapshot {
  readonly active: string;
  readonly queued: string;
  readonly done: string;
  readonly lastPoll: string;
}

export interface FleetMachineSummary {
  readonly registered: number;
  readonly online: number;
  readonly offline: number;
}

export interface FleetPort {
  cwd(): string;
  fleetStatePath(): string;
  /** What happened in the runs on this machine, oldest first. */
  runEvents(): Promise<readonly RunEvent[]>;
  hasTmux(): Promise<boolean>;
  fileExists(path: string): boolean;
  dirExists(path: string): boolean;
  isGitRepo(path: string): boolean;
  /** `owner/name` of the repository's remote, or its folder's name. */
  repoName(path: string): Promise<string>;
  readTextFile(path: string): string | null;
  writeTextAtomic(path: string, content: string): void;
  removeFile(path: string): void;
  listSiblingGitRepos(cwd: string): readonly string[];
  tmuxHasSession(sessionName: string): Promise<boolean>;
  tmuxStartDaemonSession(
    sessionName: string,
    repoPath: string,
    daemonConfigPath: string,
    repo: string,
  ): Promise<void>;
  /** Gives a daemon that cannot work the time to end. */
  settle(): Promise<void>;
  /** Ends the daemon of `repo` as `daemon stop` does, with its running jobs, and its session. */
  stopDaemonSession(sessionName: string, repoPath: string, repo?: string): Promise<void>;
  readDaemonSnapshot(repo?: string): Promise<FleetDaemonSnapshot>;
  readMachineSummary(): FleetMachineSummary | null;
  runDiscover(
    args: readonly string[],
  ): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }>;
  emitEventLine(
    type: string,
    fields: Readonly<Record<string, string | number>>,
    jsonlLine: string,
  ): Promise<void>;
  nowIso(): string;
  nowEpoch(): number;
}
