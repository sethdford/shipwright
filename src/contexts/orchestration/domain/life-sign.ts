/** The last thing a run was seen to do, and for how long it has done nothing since. */
export interface LifeSign {
  readonly mark: string;
  readonly sinceMs: number;
  readonly quietChecks: number;
}

export interface QuietLimits {
  readonly checksBeforeWarn: number;
  readonly checksBeforeKill: number;
}

/**
 * One test command or one turn of the model may take 30 minutes and say nothing meanwhile. So a
 * short `poll_interval`, which makes the checks come fast, never makes a run stuck before this.
 */
export const LONGEST_QUIET_MS = 45 * 60_000;

export type LifeVerdict = "alive" | "stalled" | "stuck";

/** `mark` stands for all that the run has written so far: any difference is a sign of life. */
export function checkLife(
  before: LifeSign | null,
  mark: string,
  nowMs: number,
  limits: QuietLimits,
): { readonly sign: LifeSign; readonly verdict: LifeVerdict } {
  if (before?.mark !== mark) {
    return { sign: { mark, sinceMs: nowMs, quietChecks: 0 }, verdict: "alive" };
  }
  const sign = { ...before, quietChecks: before.quietChecks + 1 };
  const long = nowMs - sign.sinceMs >= LONGEST_QUIET_MS;
  if (long && sign.quietChecks >= limits.checksBeforeKill) return { sign, verdict: "stuck" };
  return { sign, verdict: sign.quietChecks >= limits.checksBeforeWarn ? "stalled" : "alive" };
}
