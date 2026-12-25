import type { Durability } from "../../shared/kernel/durability";
import type { AdapterError } from "../../shared/kernel/ports";
import type { Result } from "../../shared/kernel/result";
import type { DaemonGithubWriter } from "../integrations";
import type { DaemonEvent } from "./domain/daemon-metrics";
import type { RecurringFailureEntry } from "./domain/daemon-patrol";
import type { DaemonActiveJobView, DaemonCompletedJobView } from "./domain/daemon-render";
import type { DaemonIssue, QualityMemory, TemplateWeight } from "./domain/daemon-triage";
import type { WorkerPool } from "./domain/fleet";
import type { PoolDemand } from "./domain/fleet-pool";
import type { SafetyPorts } from "./ports";

export interface DaemonConfigStore {
  readConfig(path?: string): Promise<Result<unknown | null, AdapterError>>;
  writeDefaultConfig(
    path: string,
    content: string,
  ): Promise<Result<"created" | "exists", AdapterError>>;
}

export interface PreflightReport {
  readonly required: readonly { readonly tool: string; readonly ok: boolean }[];
  readonly optional: readonly { readonly tool: string; readonly ok: boolean }[];
  readonly insideGitRepo: boolean;
  readonly baseBranchExists: boolean;
  readonly ghAuthenticated: boolean;
}

export interface SystemResources {
  readonly cpuCores: number;
  readonly loadAvg1m: number;
  readonly availMemGb: number;
}

export interface DaemonRuntimePort {
  currentPid(): number;
  readPid(): Promise<number | null>;
  writePid(pid: number): Promise<Result<void, AdapterError>>;
  removePid(): Promise<void>;
  isPidAlive(pid: number): Promise<boolean>;
  acquireStartLock(): Promise<Result<() => void, AdapterError>>;
  hasShutdownFlag(): Promise<boolean>;
  touchShutdownFlag(): Promise<void>;
  removeShutdownFlag(): Promise<void>;
  signalProcessTree(pid: number, signal: "SIGTERM" | "SIGKILL"): Promise<void>;
  sleep(ms: number): Promise<void>;
  preflight(baseBranch: string, checkGithub: boolean): Promise<PreflightReport>;
  checkAuth(checkGithub: boolean): Promise<{ readonly ghOk: boolean; readonly claudeOk: boolean }>;
  launchDetachedTmux(
    sessionName: string,
    args: readonly string[],
  ): Promise<Result<void, AdapterError>>;
  killTmuxSession(sessionName: string): Promise<void>;
  systemResources(): Promise<SystemResources>;
}

export interface DaemonIssueSource {
  listOpenIssues(
    watchLabel: string,
    limit: number,
  ): Promise<Result<readonly DaemonIssue[], AdapterError>>;
  isIssueClosed(issueNum: number): Promise<Result<boolean, AdapterError>>;
  /** `closedAt` is null while the issue is open. */
  issueNow(
    issueNum: number,
  ): Promise<Result<{ readonly title: string; readonly closedAt: string | null }, AdapterError>>;
  /** Whether the issue is still open and still has the watch label. */
  isIssueWanted(issueNum: number, watchLabel: string): Promise<Result<boolean, AdapterError>>;
  isPrMerged(pr: number): Promise<Result<boolean, AdapterError>>;
  findDraftPrForIssue(issueNum: number): Promise<Result<number | null, AdapterError>>;
}

export interface SpawnPipelineSpec {
  readonly issue: number;
  readonly title: string;
  readonly template: string;
  readonly baseBranch: string;
  readonly model: string;
  readonly effortLevel: string;
  readonly fallbackModel: string;
  readonly skipGates: boolean;
  readonly retryAttempt: number;
  /** Goes on with the run that waited in the issue's worktree, instead of starting a new one. */
  readonly resume?: boolean;
}

export interface SpawnedJob {
  readonly issue: number;
  readonly title: string;
  readonly pid: number;
  readonly worktree: string;
  readonly branch: string;
  readonly startedAt: string;
  readonly startedEpochSec: number;
}

export type JobPollResult =
  | { readonly state: "running" }
  | {
      readonly state: "exited";
      readonly exitCode: number;
      readonly logTail: string;
      /** The stage at which the pipeline stopped for a person; its worktree is needed to go on. */
      readonly waitingAt?: string;
    };

/** A pipeline that stopped for a person, with the worktree that is needed to go on. */
export interface WaitingRun {
  readonly issue: number;
  readonly runId: string;
  readonly stage: string;
  readonly worktree: string;
}

export interface DaemonWorkerPort {
  spawnPipeline(spec: SpawnPipelineSpec): Promise<Result<SpawnedJob, AdapterError>>;
  pollJob(job: SpawnedJob): Promise<JobPollResult>;
  /**
   * Stands for all that the job has written so far, so that it differs after any sign of life.
   * Null when nobody can tell, and while a person has paused the job.
   */
  lifeMark(job: SpawnedJob): Promise<string | null>;
  /** Asks the job to stop; a second call for the same job forces it. */
  killJob(job: SpawnedJob): Promise<void>;
  cleanupWorktree(worktree: string, branch: string): Promise<void>;
  /** The same for an issue whose job another daemon started, if its worktree still exists. */
  cleanupIssue(issue: number): Promise<void>;
  /** The run of this issue that waits for a person, also one that an earlier daemon started. */
  waitingRun(issue: number): Promise<WaitingRun | null>;
  /** Every run of this repository that waits for a person. */
  waitingRuns(): Promise<readonly WaitingRun[]>;
}

export interface LegacyDaemonState {
  readonly startedAt: string;
  readonly lastPoll: string;
  readonly activeJobs: readonly DaemonActiveJobView[];
  readonly queued: readonly number[];
  readonly completed: readonly DaemonCompletedJobView[];
}

export interface DaemonObservabilityReader {
  /** Everything that runs and daemons wrote, oldest first, each event once. */
  events(): Promise<Result<readonly DaemonEvent[], AdapterError>>;
  readLegacyState(): Promise<LegacyDaemonState | null>;
  /** The issues that wait for a free worker. */
  queuedIssues(): Promise<readonly number[]>;
  readLogTail(lines: number): Promise<readonly string[] | null>;
  readQualityMemory(): Promise<QualityMemory | null>;
  readTemplateWeights(): Promise<Readonly<Record<string, TemplateWeight>> | null>;
  readScriptNames(): Promise<readonly string[]>;
  readRecurringFailures(): Promise<readonly RecurringFailureEntry[]>;
}

/** Sends a daemon notice to the configured webhook (`notifications.slack_webhook`). */
export interface DaemonNotifier {
  notify(webhookUrl: string, text: string): Promise<void>;
}

/** The repositories of an organization, each with a clone of its own on this machine. */
export interface OrgRepos {
  /** Those with an open issue that has the label, as `owner/name` in small letters. */
  withWork(org: string, watchLabel: string): Promise<Result<readonly string[], AdapterError>>;
  /** Those that an earlier daemon cloned. */
  cloned(org: string): Promise<readonly string[]>;
  /** Clones the repository when it is not there yet. The branch is its default one. */
  open(
    repo: string,
  ): Promise<Result<{ readonly ports: DaemonPorts; readonly baseBranch: string }, AdapterError>>;
}

/** The workers that this repository shares with the others of its fleet. */
export interface FleetPool {
  /** What `fleet start` wrote down. Null while no fleet with a pool runs this repository. */
  settings(): Promise<WorkerPool | null>;
  /** What each repository of the fleet has to do. */
  demand(): Promise<readonly PoolDemand[]>;
}

export interface DaemonPorts {
  readonly durability: Durability;
  readonly safety: SafetyPorts;
  readonly githubWriter: DaemonGithubWriter;
  readonly configStore: DaemonConfigStore;
  readonly runtime: DaemonRuntimePort;
  readonly issues: DaemonIssueSource;
  readonly workers: DaemonWorkerPort;
  readonly obs: DaemonObservabilityReader;
  readonly org: OrgRepos;
  readonly pool: FleetPool;
  readonly notifier?: DaemonNotifier;
  readonly now: () => number;
  readonly testMode: boolean;
  /** The repository, for a daemon that works next to those of other repositories (ADR-0079). */
  readonly repo?: string;
  /** This machine's name when machines share the store; empty when the store is this machine's own. */
  readonly machine: string;
}
