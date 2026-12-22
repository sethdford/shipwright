import type { AdapterError } from "../../shared/kernel/ports";
import type { Result } from "../../shared/kernel/result";
import type { AcceptanceMode } from "./domain/pipeline-types";

export interface AcceptanceRequest {
  readonly repoRoot: string;
  readonly mode: AcceptanceMode;
  readonly issueNumber: string;
}

export interface AcceptancePrepareRequest extends AcceptanceRequest {
  readonly goal: string;
  readonly issueBody: string;
  readonly testCmd: string;
  /** The argv that runs one test file (`{file}`), when the template configures one. */
  readonly command?: readonly string[];
  readonly model: string;
}

export interface AcceptancePrepared {
  readonly status: "locked" | "not_testable" | "failed";
  /** Why, for `not_testable` and `failed`. */
  readonly detail: string;
  /** What the builder is told about the locked tests; empty unless `locked`. */
  readonly brief: string;
  readonly tests: readonly string[];
  readonly log: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number;
}

export interface AcceptanceGateResult {
  /** `none`: no tests were locked on this branch. `warned`: they failed, in `warn` mode. */
  readonly status: "passed" | "warned" | "failed" | "none";
  readonly detail: string;
  readonly log: string;
}

/** Spec-first acceptance tests (ADR-0015). An error means they could not be written or run at all. */
export interface PipelineAcceptancePort {
  /** Writes the tests, proves them red, commits and locks them, or reuses this branch's lock. */
  prepare(req: AcceptancePrepareRequest): Promise<Result<AcceptancePrepared, AdapterError>>;
  /** Restores the locked tests, checks for tampering, and requires every one to pass. */
  gate(req: AcceptanceRequest): Promise<Result<AcceptanceGateResult, AdapterError>>;
}
