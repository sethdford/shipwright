import type { Durability, FenceToken, IdempotencyKey } from "../../shared/kernel/durability";
import type { AdapterError, AgentRunner } from "../../shared/kernel/ports";
import type { Result } from "../../shared/kernel/result";
import type { PipelineTemplate } from "./domain/pipeline-types";
import type { TextArtifactStore } from "./loop-ports";
import type { CommandRunner, WriteOutcome } from "./ports";

export interface PipelineIssue {
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly labels: readonly string[];
  readonly milestone?: string;
}

export interface PipelineGithubReader {
  isAvailable(): Promise<boolean>;
  getIssue(issueNumber: number): Promise<Result<PipelineIssue, AdapterError>>;
}

export interface CreatePullRequestInput {
  readonly title: string;
  readonly body: string;
  readonly base: string;
  readonly head: string;
  readonly labels: readonly string[];
  readonly reviewers: readonly string[];
}

export interface CreatedPullRequest {
  readonly url: string;
  readonly action: WriteOutcome;
}

/**
 * Fenced GitHub writes for the delivery pipeline (rule F10: implemented ONLY in
 * `src/adapters/github/gh-github-writer.ts`). Every call requires a live `FenceToken` and
 * `IdempotencyKey` checked via `SideEffects`.
 */
export interface DeliveryGithubWriter {
  createPullRequest(
    fence: FenceToken,
    key: IdempotencyKey,
    req: CreatePullRequestInput,
  ): Promise<Result<CreatedPullRequest, AdapterError>>;
  commentOnIssue(
    fence: FenceToken,
    key: IdempotencyKey,
    issueNumber: number,
    body: string,
  ): Promise<Result<WriteOutcome, AdapterError>>;
  editIssueLabels(
    fence: FenceToken,
    key: IdempotencyKey,
    issueNumber: number,
    addLabels: readonly string[],
  ): Promise<Result<WriteOutcome, AdapterError>>;
  pushBranch(
    fence: FenceToken,
    key: IdempotencyKey,
    repoDir: string,
    branch: string,
  ): Promise<Result<WriteOutcome, AdapterError>>;
}

export interface PipelineGitPort {
  isGitRepo(cwd: string): Promise<boolean>;
  repoRoot(cwd: string): Promise<Result<string, AdapterError>>;
  currentBranch(cwd: string): Promise<Result<string, AdapterError>>;
  headSha(cwd: string): Promise<Result<string, AdapterError>>;
  checkoutNewBranch(cwd: string, branch: string): Promise<Result<void, AdapterError>>;
  checkoutBranch(cwd: string, branch: string): Promise<Result<void, AdapterError>>;
  detectTestCmd(cwd: string): Promise<string>;
  diffStat(cwd: string, baseBranch: string): Promise<string>;
}

/** ADR-0011 judged patch handoff: build loop runs in a disposable clone and crosses only as a judged patch. */
export interface PatchHandoffPort {
  prepare(trustedRepo: string, baseSha: string): Promise<Result<string, AdapterError>>;
  exportAndApply(
    trustedRepo: string,
    baseSha: string,
    agentDir: string,
    commitMessage: string,
  ): Promise<Result<{ readonly applied: boolean; readonly sha?: string }, AdapterError>>;
  cleanup(agentDir: string): Promise<void>;
}

export interface PipelineTemplateLoader {
  find(
    name: string,
    projectRoot: string,
  ): Promise<Result<{ readonly path: string; readonly template: PipelineTemplate }, AdapterError>>;
  list(projectRoot: string): Promise<Result<readonly PipelineTemplate[], AdapterError>>;
}

export interface PipelineBuildLoopRequest {
  readonly repoDir: string;
  readonly goal: string;
  readonly testCmd: string;
  readonly maxIterations: number;
  readonly model: string;
  readonly local: boolean;
}

export interface PipelineLoopRunner {
  runBuildLoop(
    req: PipelineBuildLoopRequest,
  ): Promise<Result<{ readonly output: string }, AdapterError>>;
}

export interface PipelineCostEntry {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly model: string;
  readonly issueNumber: string;
  readonly costUsd: number;
}

export interface PipelineCostRecorder {
  record(entry: PipelineCostEntry): Promise<void>;
}

export interface PipelinePreflightPort {
  check(projectRoot: string): Promise<Result<void, AdapterError>>;
}

export interface PipelinePorts {
  readonly durability: Durability;
  readonly agent: AgentRunner;
  readonly commands: CommandRunner;
  readonly git: PipelineGitPort;
  readonly handoff: PatchHandoffPort;
  readonly githubReader: PipelineGithubReader;
  readonly githubWriter: DeliveryGithubWriter;
  readonly artifacts: TextArtifactStore;
  readonly templates: PipelineTemplateLoader;
  readonly loopRunner: PipelineLoopRunner;
  readonly costs: PipelineCostRecorder;
  readonly preflight: PipelinePreflightPort;
  readonly now: () => number;
  readonly cwd: () => string;
}
