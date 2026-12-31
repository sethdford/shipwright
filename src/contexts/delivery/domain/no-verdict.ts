/** Why a test command said nothing about the change: an agent that takes it for a failing test undoes right work. */

/** What the shell answers when a program is not there, or may not be run. */
const NOT_STARTED = new Set([126, 127]);
/** 128 and the number of SIGKILL: mostly the machine ran out of memory. */
const KILLED = 137;

export interface Ended {
  readonly passed: boolean;
  readonly timedOut: boolean;
  readonly exitCode?: number;
}

export const didNotStart = (o: Ended): boolean =>
  !o.passed && !o.timedOut && NOT_STARTED.has(o.exitCode ?? 0);

/** Null when the command ran to its end, so that what it says counts. */
export function whyNoVerdict(o: Ended): string | null {
  if (o.passed) return null;
  if (o.timedOut) return "the command did not finish in time";
  if (didNotStart(o)) return `a program was not found or could not be run (exit ${o.exitCode})`;
  if (o.exitCode === KILLED) return "the command was killed, as when the memory runs out";
  return null;
}

const LABEL = "[NO TEST RESULT: ";

export const isNoVerdict = (said: string): boolean => said.startsWith(LABEL);

/** The label that an agent reads before the output. */
export const noVerdictLabel = (why: string): string =>
  `${LABEL}${why}. This is not a failing test: do not undo or rewrite the change because of it, unless the change caused it.]`;
