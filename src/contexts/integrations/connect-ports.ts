/** Port definitions for `shipwright connect`. */
import type { ActiveJobSummary, ConnectEvent, TeamConfig } from "./domain/connect";

export interface ConnectIO {
  out(text: string): void;
  err(text: string): void;
}

export interface ConnectPaths {
  readonly shipwrightDir: string;
  readonly pidFile: string;
  readonly teamConfigFile: string;
  readonly connectLog: string;
  readonly daemonPidFile: string;
}

export interface ConnectWork {
  readonly activeJobs: readonly ActiveJobSummary[];
  readonly queued: readonly number[];
  readonly events: readonly ConnectEvent[];
}

export interface ConnectPort {
  paths(): ConnectPaths;
  ensureShipwrightDir(): void;
  readPidFile(path: string): number | null;
  writePidFile(pid: number): void;
  removePidFile(): void;
  isProcessAlive(pid: number): boolean;
  stopProcess(pid: number): Promise<void>;
  processStartTime(pid: number): Promise<string | null>;
  readTeamConfig(): TeamConfig | null;
  saveTeamConfig(serializedJson: string): void;
  /** The daemon's jobs, the issues that wait, and all events of the run history, oldest first. */
  readWork(): Promise<ConnectWork>;
  readDefaultDashboardPort(): number;
  resolveGitUserName(): Promise<string | null>;
  resolveShortHostname(): Promise<string>;
  resolveFullHostname(): Promise<string>;
  resolvePlatform(): Promise<string>;
  readTokenFromFile(path: string): string | null;
  readTokenFromStdin(): Promise<string | null>;
  verifyInvite(dashboardUrl: string, inviteToken: string): Promise<string>;
  sendHeartbeat(dashboardUrl: string, payloadJson: string): Promise<string>;
  sendDisconnect(dashboardUrl: string, payloadJson: string): Promise<void>;
  spawnHeartbeatWorker(
    dashboardUrl: string,
    developerId: string,
    machineName: string,
  ): Promise<number>;
  appendConnectLog(line: string): void;
  nowIso(): string;
  sleep(ms: number): Promise<void>;
  onShutdownSignal(handler: () => Promise<void>): void;
  recordEvent(type: string, details: Readonly<Record<string, string>>): Promise<void>;
}
