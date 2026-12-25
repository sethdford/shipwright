import type { FenceToken } from "../../../shared/kernel/durability";
import type { LoopOptions } from "../domain/loop-args";
import {
  assessProgress,
  DEFAULT_PROGRESS_POLICY,
  type IterationSnapshot,
  type ProgressVerdict,
} from "../domain/progress";
import type { LoopPorts } from "../loop-ports";

export interface LoopProgressInput {
  readonly iteration: number;
  readonly insertions: number;
  readonly newCommits: number;
  readonly testsPassed: boolean;
  readonly testOutput: string;
  /** The names of the failing tests, where the test runner tells them. */
  readonly failing: readonly string[];
  readonly completedSignal: boolean;
}

const TELLS_THE_ERROR = /error|exception|fail|expected|cannot|not found|panic|undefined/i;

/** What went wrong, short: the failing tests, or else the line that tells the error. */
export function errorOf(output: string, failing: readonly string[]): string {
  if (failing.length > 0) return `failing: ${failing.join(", ")}`;
  const lines = output
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  // A test runner's first line is often its own name, the same whatever is wrong.
  return (lines.find((l) => TELLS_THE_ERROR.test(l)) ?? lines[0] ?? "red-tests").slice(0, 120);
}

/**
 * Records a test-signal snapshot into `history`, evaluates `assessProgress` (W2-05/W2-06),
 * journals `loop.progress`, and updates the CI `SHIPWRIGHT-PROGRESS` marker via `ports.progressMarker`.
 * When no test command is configured, records nothing and never stalls (C5).
 */
export async function recordLoopProgress(
  opts: LoopOptions,
  history: IterationSnapshot[],
  input: LoopProgressInput,
  fence: FenceToken,
  ports: LoopPorts,
): Promise<{ readonly recorded: boolean; readonly verdict: ProgressVerdict }> {
  if (!opts.testCmd.trim()) {
    return {
      recorded: false,
      verdict: { kind: "progressing", reasons: ["no test command configured"] },
    };
  }
  const { failing } = input;
  history.push({
    index: input.iteration,
    passingTests: input.testsPassed ? 1 : null,
    // Without names the suite counts as one test, and a round can only turn it green or not.
    failingTests: failing.length > 0 || input.testsPassed ? failing : ["suite"],
    diffLines: input.insertions,
    newCommits: input.newCommits,
    errorFingerprint: input.testsPassed ? null : errorOf(input.testOutput, failing),
    loopCompleteClaimed: input.completedSignal,
  });
  const verdict = assessProgress(history, DEFAULT_PROGRESS_POLICY);
  const at = new Date(ports.now()).toISOString();
  await ports.durability.journal.append(fence, {
    type: "loop.progress",
    at,
    data: { iteration: input.iteration, kind: verdict.kind, reasons: verdict.reasons },
  });
  await ports.progressMarker?.record(verdict.kind, at);
  return { recorded: true, verdict };
}

export interface GateProgressCheckInput {
  readonly iteration: number;
  readonly insertions: number;
  readonly totalCommits: number;
  readonly gate: {
    readonly passed: boolean;
    readonly output: string;
    readonly verdict: { readonly verdict: string };
    readonly failing: readonly string[];
  };
  readonly completedSignal: boolean;
}

/** Journals `loop.test_gate`, evaluates progress, and returns a stall reason when stuck on red tests. */
export async function journalTestGateAndProgress(
  opts: LoopOptions,
  history: IterationSnapshot[],
  input: GateProgressCheckInput,
  fence: FenceToken,
  ports: LoopPorts,
): Promise<{ readonly stalledReason: string | null }> {
  const { passed, output, verdict, failing } = input.gate;
  await ports.durability.journal.append(fence, {
    type: "loop.test_gate",
    at: new Date(ports.now()).toISOString(),
    data: {
      iteration: input.iteration,
      passed,
      verdict: verdict.verdict,
      insertions: input.insertions,
      ...(passed ? {} : { failing: failing.length, error: errorOf(output, failing).slice(0, 300) }),
    },
  });
  const prog = await recordLoopProgress(
    opts,
    history,
    {
      iteration: input.iteration,
      insertions: input.insertions,
      newCommits: input.totalCommits,
      testsPassed: passed,
      testOutput: output,
      failing,
      completedSignal: input.completedSignal,
    },
    fence,
    ports,
  );
  const stalledReason =
    prog.verdict.kind === "stalled" && !passed ? prog.verdict.reasons.join("; ") : null;
  return { stalledReason };
}
