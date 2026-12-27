import type { Durability } from "../../shared/kernel/durability";
import type { AdapterError, AgentRunner, FileReader } from "../../shared/kernel/ports";
import type { Result } from "../../shared/kernel/result";
import type { PipelineAcceptancePort } from "./acceptance-ports";
import type { HistoricalFailureSignal } from "./domain/critic-rubric";
import type { ProgressKind } from "./domain/progress";
import type { RunLessonsPort } from "./lesson-ports";
import type { CommandRunner } from "./ports";

/** Plain-text artifact store for compatibility files (`.claude/loop-state.md`, pipeline artifacts). */
export interface TextArtifactStore {
  read(path: string): Promise<Result<string, AdapterError>>;
  write(path: string, text: string): Promise<Result<void, AdapterError>>;
  exists(path: string): Promise<boolean>;
  remove(path: string): Promise<Result<void, AdapterError>>;
  list(dir: string): Promise<Result<readonly string[], AdapterError>>;
}

export interface LoopGitPort {
  isGitRepo(cwd: string): Promise<boolean>;
  repoRoot(cwd: string): Promise<Result<string, AdapterError>>;
  headSha(cwd: string): Promise<Result<string, AdapterError>>;
  /** Lines changed from `base` (default HEAD) to the working tree, commits since `base` included. */
  diffStatInsertions(cwd: string, base?: string): Promise<number>;
  diffText(cwd: string, base?: string): Promise<string>;
  diffHash(cwd: string, base?: string): Promise<string>;
  statusShort(cwd: string): Promise<string>;
  recentLog(cwd: string, count: number): Promise<string>;
  commitCount(cwd: string, sinceSha: string): Promise<number>;
  autoCommit(cwd: string, message: string): Promise<Result<boolean, AdapterError>>;
  changedFileHashes?(cwd: string, base?: string): Promise<Readonly<Record<string, string>>>;
  /** The base's own tests: `lockedTests` go back to how they were before this run wrote them. */
  runBaseTests?(
    cwd: string,
    baseSha: string,
    command: string,
    lockedTests?: readonly string[],
  ): Promise<string | null>;
}

export interface DailyBudgetStatus {
  readonly exhausted: boolean;
  readonly spentUsd: number;
  readonly limitUsd: number | null;
}

export interface BudgetChecker {
  checkDailyBudget(): Promise<Result<DailyBudgetStatus, AdapterError>>;
}

/** What one agent call cost, as it goes into the ledger. */
export interface AgentCost {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly model: string;
  readonly issueNumber: string;
  readonly costUsd: number;
}

export interface AgentCostRecorder {
  record(entry: AgentCost): Promise<void>;
}

export interface LoopProgressMarkerPort {
  record(verdict: ProgressKind, recordedAtIso: string): Promise<void>;
}

/** Runs an independent execution critic inside a disposable fork of the candidate working tree. */
export interface ProbeForkPort {
  withCandidateFork<T>(
    repoRoot: string,
    baseRef: string,
    fn: (forkDir: string) => Promise<T>,
  ): Promise<Result<T, AdapterError>>;
}

export interface RepoLocalizationHit {
  readonly candidateFiles: readonly string[];
  readonly relatedTests: readonly string[];
  readonly briefText: string;
}

/** Deterministic AST/import-graph repository localizer (Move 2: Cheap Explorer). */
export interface LoopExplorerPort {
  localizeRepo(repoRoot: string, query: string): Promise<RepoLocalizationHit>;
}

/** Reads recent failure signatures from the durable Run Ledger to sharpen the Probe Critic (Move 4). */
export interface CriticRubricPort {
  loadRecentFailures(limit?: number): Promise<readonly HistoricalFailureSignal[]>;
}

/** Runs the locked acceptance tests in the loop's checkout. */
export type LockedTestsPort = Required<Pick<PipelineAcceptancePort, "runLocked">>;

export interface LoopPorts {
  readonly durability: Durability;
  readonly agent: AgentRunner;
  readonly commands: CommandRunner;
  readonly git: LoopGitPort;
  readonly artifacts: TextArtifactStore;
  readonly files: FileReader;
  readonly budget: BudgetChecker;
  readonly costs: AgentCostRecorder;
  readonly progressMarker?: LoopProgressMarkerPort;
  readonly probeFork?: ProbeForkPort;
  readonly explorer?: LoopExplorerPort;
  readonly criticRubric?: CriticRubricPort;
  readonly lessons?: RunLessonsPort;
  readonly lockedTests?: LockedTestsPort;
  /** The pipeline run that this loop builds for; messages to it are for this loop's engineer. */
  readonly pipelineRunId?: string;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly cwd: () => string;
  readonly checkClaudeAvailable: () => Promise<boolean>;
}
