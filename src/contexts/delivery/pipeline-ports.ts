import type { Durability, FenceToken, IdempotencyKey } from "../../shared/kernel/durability";
import type { AdapterError, AgentRunner } from "../../shared/kernel/ports";
import type { ReceiptKeyring } from "../../shared/kernel/receipt-seal";
import type { Result } from "../../shared/kernel/result";
import type { LockedTestsRef, PipelineAcceptancePort } from "./acceptance-ports";
import type { BaseMergePort } from "./base-merge-port";
import type { PipelineDeployPort } from "./deploy-ports";
import type { CountedSize } from "./domain/change-size";
import type { PipelineTemplate } from "./domain/pipeline-types";
import type { StageFailure, StageUsage } from "./domain/stage-usage";
import type { PipelineFormatPort } from "./format-port";
import type { PipelineIntelligencePort } from "./intelligence-port";
import type { LessonRunRef, RunLessonsPort } from "./lesson-ports";
import type { AgentCostRecorder, BudgetChecker, TextArtifactStore } from "./loop-ports";
import type { MergeRecordPort } from "./merge-record-port";
import type { PatchHandoffPort } from "./patch-handoff-port";
import type { CommandRunner, StewardPorts, WriteOutcome } from "./ports";
import type { PipelineProofPort } from "./proof-ports";
import type { SecondReviewer } from "./review-ports";
import type { RunPulsePort } from "./run-pulse-port";

export type * from "./deploy-ports";
export type * from "./format-port";
export type * from "./intelligence-port";
export type * from "./patch-handoff-port";
export type * from "./proof-ports";
export type * from "./review-ports";

export interface PipelineIssue {
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly labels: readonly string[];
  readonly milestone?: string;
  /** Absent when the reader can't tell; only an explicit "closed" stops intake. */
  readonly state?: "open" | "closed";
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
  /** Squash-merges a PR (the `merge` stage). Optional: without it the merge stage fails closed.
   * With `headSha`, GitHub refuses when the PR has moved on from that commit. */
  mergePullRequestSquash?(
    fence: FenceToken,
    key: IdempotencyKey,
    pr: number,
    headSha?: string,
  ): Promise<Result<WriteOutcome, AdapterError>>;
}

export interface PipelineGitPort extends PipelineFormatPort {
  isGitRepo(cwd: string): Promise<boolean>;
  repoRoot(cwd: string): Promise<Result<string, AdapterError>>;
  currentBranch(cwd: string): Promise<Result<string, AdapterError>>;
  headSha(cwd: string): Promise<Result<string, AdapterError>>;
  checkoutNewBranch(cwd: string, branch: string): Promise<Result<void, AdapterError>>;
  /** True when the branch is left over from an earlier run. */
  branchExists?(cwd: string, branch: string): Promise<boolean>;
  checkoutBranch(cwd: string, branch: string): Promise<Result<void, AdapterError>>;
  detectTestCmd(cwd: string): Promise<string>;
  diffStat(cwd: string, baseBranch: string): Promise<string>;
  /** What the base branch resolves to here; null when it does not exist, so nothing can be compared. */
  resolveBase?(cwd: string, baseBranch: string): Promise<string | null>;
  /** The commit where the branch left its base; null when unknown. */
  forkPoint?(cwd: string, baseBranch: string): Promise<string | null>;
  /** The change against the base, cut at `maxChars` (default `MAX_DIFF_CHARS`, for prompts). */
  diffText?(cwd: string, baseBranch: string, maxChars?: number): Promise<string>;
  /** Untruncated list of all paths touched between baseBranch and HEAD (null on git error). */
  changedFiles?(cwd: string, baseBranch: string): Promise<readonly string[] | null>;
  /** What counts toward the size limit between baseBranch and HEAD; null when unknown (binary, git error). */
  countedSize?(cwd: string, baseBranch: string): Promise<CountedSize | null>;
}

export interface PipelineTemplateLoader {
  find(
    name: string,
    projectRoot: string,
  ): Promise<Result<{ readonly path: string; readonly template: PipelineTemplate }, AdapterError>>;
  list(projectRoot: string): Promise<Result<readonly PipelineTemplate[], AdapterError>>;
}

export interface PipelineBuildLoopRequest extends LockedTestsRef {
  readonly repoDir: string;
  readonly goal: string;
  readonly testCmd: string;
  readonly fastTestCmd?: string;
  readonly maxIterations: number;
  readonly maxTurns?: number;
  readonly maxMinutes?: number;
  readonly model: string;
  readonly fallbackModel?: string;
  readonly effort?: string;
  readonly dodPath?: string;
  readonly local: boolean;
  readonly auditAgent?: boolean;
  readonly maxCostUsd?: number; // What is left of the run's budget (ADR-0050).
  /** The issue the loop writes its agents' cost to. */
  readonly issueNumber?: string;
  /** The run the loop learns for (ADR-0048). */
  readonly lessonRun?: LessonRunRef;
}

export interface PipelineBuildLoopOutput extends StageUsage {
  readonly output: string;
}

export interface PipelineLoopRunner {
  runBuildLoop(
    req: PipelineBuildLoopRequest,
  ): Promise<Result<PipelineBuildLoopOutput, StageFailure>>;
}

export interface PipelinePreflightPort {
  check(projectRoot: string): Promise<Result<void, AdapterError>>;
}
export interface PipelinePorts {
  readonly durability: Durability;
  readonly agent: AgentRunner;
  /** Set when the settings reach another company's model. */
  readonly secondReviewer?: SecondReviewer;
  readonly commands: CommandRunner;
  readonly git: PipelineGitPort;
  readonly handoff: PatchHandoffPort;
  /** Merges the base into the branch (ADR-0049); without it a conflict is left to a person. */
  readonly baseMerge?: BaseMergePort;
  readonly acceptance: PipelineAcceptancePort;
  readonly githubReader: PipelineGithubReader;
  readonly githubWriter: DeliveryGithubWriter;
  readonly artifacts: TextArtifactStore;
  readonly templates: PipelineTemplateLoader;
  readonly loopRunner: PipelineLoopRunner;
  readonly costs: AgentCostRecorder;
  readonly preflight: PipelinePreflightPort;
  readonly intelligence?: PipelineIntelligencePort;
  readonly lessons?: RunLessonsPort;
  readonly proof?: PipelineProofPort;
  readonly receiptKeys?: ReceiptKeyring;
  readonly mergeRecord?: MergeRecordPort;
  /** PR steward reads and writes (ADR-0017); without them `steward` and `merge` fail closed. */
  readonly steward?: StewardPorts;
  /** `SHIPWRIGHT_DEPLOY_CMD`; without it `deploy` fails closed. */
  readonly deploy?: PipelineDeployPort;
  /** `SHIPWRIGHT_ROLLBACK_CMD`; without it a broken deploy stays live. */
  readonly rollback?: (repoRoot: string) => Promise<Result<void, AdapterError>>;
  /** The run of `shipwright-pipeline.yml` this is, whose machine is gone when a person answers. */
  readonly ciRunId?: string;
  /** Installs the packages of a worktree made for this run; returns what to tell the person. */
  readonly prepareCheckout?: (repoRoot: string) => Promise<string>;
  /** What was proven to work in this repository (ADR-0100). */
  readonly facts?: import("./repo-facts-port").RepoFactsPort;
  readonly notify?: (webhookUrl: string, text: string) => Promise<void>;
  readonly sleep?: (ms: number) => Promise<void>;
  /** The status a URL answers a GET with, after redirects; null when it does not answer. */
  readonly httpStatus?: (url: string) => Promise<number | null>;
  /** Daily budget; agent stages do not start once it is spent. */
  readonly budget?: BudgetChecker;
  readonly progressMarker?: import("./loop-ports").LoopProgressMarkerPort;
  readonly pulse?: RunPulsePort;
  readonly now: () => number;
  readonly cwd: () => string;
}
