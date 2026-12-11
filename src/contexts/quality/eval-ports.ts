import type { AdapterError } from "../../shared/kernel/ports";
import type { Result } from "../../shared/kernel/result";
import type { CiUsage, CostLedgerEntry } from "./domain/ci-cost";
import type { HoldoutCase, HoldoutManifest, ScenarioOutcome } from "./domain/holdout-corpus";

/**
 * Read-only access to the private holdout corpus (W2-23, #8639).
 * Intentionally exposes NO write methods: holdout edits happen only by human-approved PR.
 */
export interface HoldoutCorpusStore {
  load(expectedCommitSha?: string): Promise<Result<HoldoutManifest, AdapterError>>;
}

/**
 * Durable CI cost ledger store (W2-12, #8600).
 * `readable: false` distinguishes a missing/unrestored ledger from an empty one (fail closed).
 */
export interface CiCostStore {
  readAll(): Promise<
    Result<
      { readonly entries: readonly CostLedgerEntry[]; readonly readable: boolean },
      AdapterError
    >
  >;
  append(entry: CostLedgerEntry): Promise<Result<void, AdapterError>>;
}

export interface CaseExecutionResult {
  readonly pass: boolean;
  readonly usage: CiUsage | null;
  readonly scenarios: readonly ScenarioOutcome[];
  readonly touchedPaths: readonly string[];
  readonly fenceViolations: number;
  readonly oracleTampering: boolean;
  readonly worktreeFiles?: readonly string[];
  readonly promptText?: string;
}

/** Runs one holdout case under one policy and a hard per-invocation USD budget. */
export interface EvalCaseExecutor {
  execute(
    evalCase: HoldoutCase,
    policy: string,
    maxBudgetUsd: number,
    invocationId: string,
  ): Promise<Result<CaseExecutionResult, AdapterError>>;
}

/** Ports required by the holdout eval corpus harness (W2-12, W2-13, W2-14, W2-17). */
export interface EvalHarnessPorts {
  readonly now: () => number;
  readonly corpus: HoldoutCorpusStore;
  readonly costs: CiCostStore;
  readonly executor: EvalCaseExecutor;
}
