/** What a run learns from its own failed checks, and what earlier runs can tell it (ADR-0048). */
export interface LessonRunRef {
  readonly repoRoot: string;
  readonly runId: string;
}

export interface RunLessonsPort {
  /** Lessons for a check that just failed, or else for the task. Empty when there are none. */
  recall(
    run: LessonRunRef,
    query: { readonly task?: string; readonly error?: string },
  ): Promise<string>;
  /** How the last run on `issue` failed; empty when it did not. */
  lastAttempt(run: LessonRunRef, issue: string): Promise<string>;
  /** The run on `issue` ended: `failure` is null when it succeeded. */
  attemptEnded(run: LessonRunRef, issue: string, failure: AttemptFailure | null): Promise<void>;
  checkFailed(
    run: LessonRunRef,
    failure: { readonly stage: string; readonly error: string },
  ): Promise<void>;
  /** The check that ended with `error` passed after an edit to `files`. */
  repaired(run: LessonRunRef, repair: RunRepair): Promise<void>;
  finished(
    run: LessonRunRef,
    result: { readonly success: boolean; readonly repairs: number; readonly costUsd: number },
  ): Promise<void>;
}

export interface AttemptFailure {
  readonly stage: string;
  readonly error: string;
  readonly tried?: string;
  readonly files?: readonly string[];
}

export interface RunRepair {
  readonly stage: string;
  readonly error: string;
  readonly fix: string;
  readonly files: readonly string[];
}

export type FileHashes = Readonly<Record<string, string>>;

/** The test command failed; `files` is the working tree the agent then went on from. */
export interface OpenLoopFailure {
  readonly error: string;
  readonly files: FileHashes;
}
