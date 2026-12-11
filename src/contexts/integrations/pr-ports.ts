import type { Durability, FenceToken, IdempotencyKey } from "../../shared/kernel/durability";
import type { AdapterError } from "../../shared/kernel/ports";
import type { Result } from "../../shared/kernel/result";
import type { CommitCheckRun, PrInfo, PrListItem, RiskTierRules } from "./domain/pr-lifecycle";
import type { DaemonWriteOutcome } from "./ports";

export interface PrLifecycleConfig {
  readonly autoMergeEnabled: boolean;
  readonly staleDays: number;
}

export interface PrLifecycleReader {
  getPrInfo(prNumber: number): Promise<Result<PrInfo, AdapterError>>;
  getPrDiff(prNumber: number): Promise<Result<string, AdapterError>>;
  getPrChangedFiles(prNumber: number): Promise<Result<readonly string[], AdapterError>>;
  listOpenPrs(): Promise<Result<readonly PrListItem[], AdapterError>>;
  getRepoNameWithOwner(): Promise<Result<string | null, AdapterError>>;
  getCommitCheckRuns(
    ownerRepo: string,
    headSha: string,
  ): Promise<Result<readonly CommitCheckRun[], AdapterError>>;
}

/** Fenced, idempotent GitHub writes for `shipwright pr` (rule F10). */
export interface PrLifecycleWriter {
  postPrComment(
    fence: FenceToken,
    key: IdempotencyKey,
    pr: number,
    body: string,
  ): Promise<Result<DaemonWriteOutcome, AdapterError>>;
  mergePullRequest(
    fence: FenceToken,
    key: IdempotencyKey,
    pr: number,
  ): Promise<Result<DaemonWriteOutcome, AdapterError>>;
  closePullRequest(
    fence: FenceToken,
    key: IdempotencyKey,
    pr: number,
    deleteBranch: boolean,
  ): Promise<Result<DaemonWriteOutcome, AdapterError>>;
  commentOnIssue(
    fence: FenceToken,
    key: IdempotencyKey,
    issue: number,
    body: string,
  ): Promise<Result<DaemonWriteOutcome, AdapterError>>;
}

export interface PrConfigReader {
  readPrLifecycleConfig(): PrLifecycleConfig;
  readRiskTierRules(): RiskTierRules | null;
}

export interface PrLifecyclePorts {
  readonly durability: Durability;
  readonly reader: PrLifecycleReader;
  readonly writer: PrLifecycleWriter;
  readonly config: PrConfigReader;
  readonly appendEventLine: (line: string) => void;
  readonly now: () => number;
}
