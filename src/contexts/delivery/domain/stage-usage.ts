import type { AdapterError, AgentFailure, AgentFailureKind } from "../../../shared/kernel/ports";
import { err, type Result } from "../../../shared/kernel/result";
import type { PipelineState } from "./pipeline-types";

/** What agent calls consumed. A field is absent when nothing reported it. */
export interface StageUsage {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly costUsd?: number;
}

/** What a stopped steward pass leaves for the next one. */
export type Learned = Partial<
  Pick<PipelineState, "passedOnRerun" | "notRechecked" | "stewardStoppedAt">
>;

/** A failure that still says what was spent before it: a failed agent call costs money too. */
export interface StageFailure extends AdapterError {
  readonly usage?: StageUsage;
  /** Why the agent call failed, when it was one; the router learns from it (ADR-0014). */
  readonly agentFailure?: AgentFailureKind;
  /** Why the engineer says that no correct change can pass a locked acceptance test (ADR-0058). */
  readonly objection?: string;
  /** Set when a check gave no answer: a new build would have nothing to fix (ADR-0059). */
  readonly nothingToRepair?: boolean;
  /** What a run that goes on from this failure has to know (ADR-0089). */
  readonly learned?: Learned;
}

export function addUsage(a: StageUsage, b: StageUsage): Required<StageUsage> {
  return {
    inputTokens: (a.inputTokens ?? 0) + (b.inputTokens ?? 0),
    outputTokens: (a.outputTokens ?? 0) + (b.outputTokens ?? 0),
    costUsd: (a.costUsd ?? 0) + (b.costUsd ?? 0),
  };
}

export const agentFailed = (e: AgentFailure): Result<never, StageFailure> =>
  err({ kind: "failed", message: e.message, usage: e.usage, agentFailure: e.kind });

/** Refused for the account or a usage limit: another attempt now would be refused too. */
export const refusedAgain = (kind: AgentFailureKind | undefined): boolean =>
  kind === "auth" || kind === "usage_limit";

/** Out of turns or budget: the agent gave no answer, but what it did until then is there. */
export const stoppedAtLimit = (kind: AgentFailureKind): boolean =>
  kind === "max_turns" || kind === "budget";

/** Adds what earlier steps of a stage spent to its result, whether it succeeded or failed. */
export function alsoSpent<T extends StageUsage>(
  res: Result<T, StageFailure>,
  spent: StageUsage,
): Result<T, StageFailure> {
  if (res.ok) return { ok: true, value: { ...res.value, ...addUsage(res.value, spent) } };
  return err({ ...res.error, usage: addUsage(res.error.usage ?? {}, spent) });
}

/** The line `sw loop` ends with when the model refused the account, so its caller knows why. */
export const LOOP_ACCOUNT_REFUSED = "✗ Loop stopped: the model refused this account.";

/** The line `sw loop` prints after each iteration, so its caller knows the cost of a killed loop too. */
export function renderLoopUsage(u: Required<StageUsage>): string {
  return `LOOP_USAGE input=${u.inputTokens} output=${u.outputTokens} cost_usd=${u.costUsd.toFixed(6)}`;
}

const LOOP_USAGE = /^LOOP_USAGE input=(\d+) output=(\d+) cost_usd=(\d+\.\d+)$/gm;

/** The last running total in a loop's output; empty when it never printed one. */
export function parseLoopUsage(output: string): StageUsage {
  const last = [...output.matchAll(LOOP_USAGE)].at(-1);
  if (!last) return {};
  return {
    inputTokens: Number(last[1]),
    outputTokens: Number(last[2]),
    costUsd: Number(last[3]),
  };
}
