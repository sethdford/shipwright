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
  readonly completedSignal: boolean;
}

function fingerprintOutput(output: string): string | null {
  const first = output
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  return first ? first.slice(0, 120) : "red-tests";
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
  history.push({
    index: input.iteration,
    passingTests: input.testsPassed ? 1 : null,
    failingTests: input.testsPassed ? [] : ["suite"],
    diffLines: input.insertions,
    newCommits: input.newCommits,
    errorFingerprint: input.testsPassed ? null : fingerprintOutput(input.testOutput),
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
  await ports.durability.journal.append(fence, {
    type: "loop.test_gate",
    at: new Date(ports.now()).toISOString(),
    data: {
      iteration: input.iteration,
      passed: input.gate.passed,
      verdict: input.gate.verdict.verdict,
    },
  });
  const prog = await recordLoopProgress(
    opts,
    history,
    {
      iteration: input.iteration,
      insertions: input.insertions,
      newCommits: input.totalCommits,
      testsPassed: input.gate.passed,
      testOutput: input.gate.output,
      completedSignal: input.completedSignal,
    },
    fence,
    ports,
  );
  const stalledReason =
    prog.verdict.kind === "stalled" && !input.gate.passed ? prog.verdict.reasons.join("; ") : null;
  return { stalledReason };
}
