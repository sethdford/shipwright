/** Port interface for `shipwright pr` (autonomous PR lifecycle management). */
import type { JournalEntry } from "../../shared/kernel/durability";
import type { AdapterError, AgentRunner } from "../../shared/kernel/ports";
import type { Result } from "../../shared/kernel/result";
import type { PrInfo } from "./domain/pr-lifecycle";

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
  readonly getPrInfo: (prNumber: string) => Promise<Result<PrInfo, AdapterError>>;
  readonly getPrDiff: (prNumber: string) => Promise<Result<string, AdapterError>>;
  /** What a pipeline run wrote down; empty for a run that this machine does not know. */
  readonly readRunJournal: (runId: string) => Promise<readonly JournalEntry[]>;
  readonly listOpenAuthoredPrs: () => Promise<Result<readonly PrInfo[], AdapterError>>;
  readonly commentOnPr: (prNumber: number, body: string) => Promise<Result<void, AdapterError>>;
  /** Merges only while `headSha` is still the newest commit. */
  readonly mergePrSquash: (
    prNumber: number,
    headSha: string,
  ) => Promise<Result<void, AdapterError>>;
  readonly closePr: (prNumber: number) => Promise<Result<void, AdapterError>>;
  readonly commentOnIssue: (
    issueNumber: number,
    body: string,
  ) => Promise<Result<void, AdapterError>>;
  readonly emitEvent: (type: string, data: Readonly<Record<string, unknown>>) => Promise<void>;
}
