/**
 * Progress verdict for a build loop (W2-05, ADR-0009, #8593) and progress-aware
 * watchdog signal evaluation (W2-06, #8570, #8594). Pure F1 domain — no I/O.
 *
 * Progress means test-signal movement: diff growth and new commits are recorded
 * as activity, never as progress.
 */

export interface IterationSnapshot {
  readonly index: number;
  /** Null when the test summary could not be parsed. */
  readonly passingTests: number | null;
  readonly failingTests: readonly string[];
  readonly diffLines: number;
  readonly newCommits: number;
  readonly errorFingerprint: string | null;
  readonly loopCompleteClaimed: boolean;
}

export interface ProgressPolicy {
  /** Trailing iterations with no test movement that stall the run. */
  readonly stallIterations: number;
  /** Trailing iterations with the same error fingerprint that stall the run. */
  readonly repeatFingerprint: number;
}

export const DEFAULT_PROGRESS_POLICY: ProgressPolicy = { stallIterations: 3, repeatFingerprint: 3 };

export type ProgressKind = "progressing" | "plateau" | "stalled" | "converged";

export interface ProgressVerdict {
  readonly kind: ProgressKind;
  readonly reasons: readonly string[];
}

/** True when the failing set strictly shrank, or the passing count rose (or was first measured). */
export function movedTests(prev: IterationSnapshot, cur: IterationSnapshot): boolean {
  const before = new Set(prev.failingTests);
  const after = new Set(cur.failingTests);
  const shrank = after.size < before.size && [...after].every((name) => before.has(name));
  const passedMore =
    prev.passingTests === null
      ? cur.passingTests !== null
      : cur.passingTests !== null && cur.passingTests > prev.passingTests;
  return shrank || passedMore;
}

/** Trailing iterations, counting back from the last, with no test movement. */
export function quietStreak(history: readonly IterationSnapshot[]): number {
  let streak = 0;
  for (let i = history.length - 1; i > 0; i--) {
    const cur = history[i];
    const prev = history[i - 1];
    if (cur === undefined || prev === undefined || movedTests(prev, cur)) break;
    streak++;
  }
  return streak;
}

/** Trailing iterations that share the last non-null error fingerprint. */
export function repeatStreak(history: readonly IterationSnapshot[]): number {
  const last = history.at(-1)?.errorFingerprint;
  if (last === null || last === undefined) return 0;
  let streak = 0;
  for (let i = history.length - 1; i >= 0 && history[i]?.errorFingerprint === last; i--) streak++;
  return streak;
}

export function assessProgress(
  history: readonly IterationSnapshot[],
  policy: ProgressPolicy = DEFAULT_PROGRESS_POLICY,
): ProgressVerdict {
  const last = history.at(-1);
  if (last === undefined) return { kind: "progressing", reasons: ["no iterations yet"] };
  // A completion claim alone is not convergence: the tests must be green in the same iteration.
  if (last.loopCompleteClaimed && last.failingTests.length === 0 && last.passingTests !== null) {
    return { kind: "converged", reasons: ["completion claimed and tests green"] };
  }
  const quiet = quietStreak(history);
  const repeats = repeatStreak(history);
  if (quiet >= policy.stallIterations) {
    return { kind: "stalled", reasons: [`no test movement for ${quiet} iterations`] };
  }
  if (repeats >= policy.repeatFingerprint) {
    return { kind: "stalled", reasons: [`same error for ${repeats} iterations`] };
  }
  if (quiet >= 2) return { kind: "plateau", reasons: [`no test movement for ${quiet} iterations`] };
  return { kind: "progressing", reasons: ["test signal moved recently or history is short"] };
}
