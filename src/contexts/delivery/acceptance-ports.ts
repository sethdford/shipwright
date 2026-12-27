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
  /**
   * The repository's formatter, run on the tests before they are locked. Locked tests are restored
   * byte for byte, so formatting them later fails the integrity check (#9230); left unformatted,
   * they fail the repository's own lint in CI.
   */
  readonly formatCmd?: string;
  /**
   * The repository's check of test files against its own rules, run with the test paths appended
   * before the tests are proven red and locked. A locked test that breaks them can never pass the
   * repository's checks, because nobody may edit it (#9280).
   */
  readonly rulesCmd?: string;
  /** The writer is told this limit, and longer test files go back to it once (ADR-0064). */
  readonly maxTestLines?: number;
  /** Why the engineer says that no correct change can pass the locked tests (ADR-0058). */
  readonly objection?: string;
}

export interface AcceptancePrepared {
  readonly status: "locked" | "not_testable" | "failed";
  /** Why, for `not_testable` and `failed`. */
  readonly detail: string;
  /** What the builder is told about the locked tests; empty unless `locked`. */
  readonly brief: string;
  readonly tests: readonly string[];
  /** The lock that the gate trusts, outside the working tree. */
  readonly lockFile?: string;
  /** Why the first locked tests were replaced after an objection; empty when they were not. */
  readonly replaced?: string;
  /** What the independent reader said about the objection. */
  readonly verdict?: string;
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

/** The locked tests as a build loop gets them. */
export interface LockedTestsRef {
  readonly lockedTests?: readonly string[];
  /** Their lock, when the loop builds the whole change: it then has to pass them. */
  readonly lockFile?: string;
}

export interface LockedTestsResult {
  readonly passed: boolean;
  /** Which test failed and how, or which locked file was changed. */
  readonly output: string;
}

/** Spec-first acceptance tests (ADR-0015). An error means they could not be written or run at all. */
export interface PipelineAcceptancePort {
  /** Writes the tests, proves them red, commits and locks them, or reuses this branch's lock. */
  prepare(req: AcceptancePrepareRequest): Promise<Result<AcceptancePrepared, AdapterError>>;
  /** Restores the locked tests, checks for tampering, and requires every one to pass. */
  gate(req: AcceptanceRequest): Promise<Result<AcceptanceGateResult, AdapterError>>;
  /**
   * Runs the tests locked in `lockPath` in another checkout of the branch: the build loop's clone, or
   * the one for mutation tests. They are the tests the change is built against, so a wrong version of
   * it that passes the project's suite but fails them is caught. `also` names more test files that
   * have to pass; those of another kind than the locked ones are left out.
   */
  runLocked?(
    root: string,
    lockPath: string,
    timeoutMs: number,
    also?: readonly string[],
  ): Promise<Result<LockedTestsResult, AdapterError>>;
  /** True when two versions of a file run the same, because only types or comments differ. */
  sameProgram?(file: string, one: string, other: string): boolean;
}
