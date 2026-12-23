/** Port interface for `shipwright pr` (autonomous PR lifecycle management). */
import type { AdapterError, AgentRunner } from "../../shared/kernel/ports";
import type { Result } from "../../shared/kernel/result";
import type { PrCheckRun, PrInfo, RiskTierRules } from "./domain/pr-lifecycle";

export interface PrLifecycleConfig {
  readonly autoMergeEnabled: boolean;
  readonly staleDays: number;
}

export interface PrIO {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

export interface PrLifecyclePort {
  /** Reads a diff and answers; it gets no tools. */
  readonly agent: Pick<AgentRunner, "decide">;
  readonly nowMs: () => number;
  readonly readConfig: () => PrLifecycleConfig;
  readonly readRiskTierRules: () => RiskTierRules | null;
  readonly getPrInfo: (prNumber: string) => Promise<Result<PrInfo, AdapterError>>;
  readonly getPrDiff: (prNumber: string) => Promise<Result<string, AdapterError>>;
  readonly getPrChangedFiles: (prNumber: string) => Promise<readonly string[]>;
  readonly getCommitCheckRuns: (headSha: string) => Promise<readonly PrCheckRun[] | null>;
  readonly listOpenAuthoredPrs: () => Promise<Result<readonly PrInfo[], AdapterError>>;
  readonly commentOnPr: (prNumber: number, body: string) => Promise<Result<void, AdapterError>>;
  readonly mergePrSquash: (prNumber: number) => Promise<Result<void, AdapterError>>;
  readonly closePr: (prNumber: number) => Promise<Result<void, AdapterError>>;
  readonly commentOnIssue: (
    issueNumber: number,
    body: string,
  ) => Promise<Result<void, AdapterError>>;
  readonly emitEvent: (type: string, data: Readonly<Record<string, unknown>>) => Promise<void>;
}
