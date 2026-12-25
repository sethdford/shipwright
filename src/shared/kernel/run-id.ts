/**
 * The id of a new run. The time keeps ids in order of their start; the random end keeps two runs
 * that start in the same millisecond apart, because runs with one id share one lease.
 */
export const newRunId = (kind: string, now: number): string =>
  `${kind}-${now}-${crypto.randomUUID().slice(0, 8)}`;
