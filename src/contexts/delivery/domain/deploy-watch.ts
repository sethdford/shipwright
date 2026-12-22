/** What the `monitor` stage looks for after a deploy, and when it calls the deploy broken. */

export interface WatchPlan {
  readonly healthUrl: string;
  readonly logCmd: string;
  readonly logPattern: string;
  readonly minutes: number;
  readonly maxErrors: number;
}

export interface WatchTally {
  readonly checks: number;
  readonly healthFailures: number;
  readonly logErrors: number;
  /** The log command itself failed: nothing was seen, which says nothing about the deploy. */
  readonly unread: number;
  /** The last health check failed. */
  readonly downNow: boolean;
  /** Log lines that count no more; null until the first log was read. */
  readonly seen: ReadonlySet<string> | null;
}

export const POLL_S = 30;
export const NO_ERRORS: WatchTally = {
  checks: 0,
  healthFailures: 0,
  logErrors: 0,
  unread: 0,
  downNow: false,
  seen: null,
};

export const errorsIn = (t: WatchTally): number => t.healthFailures + t.logErrors + t.unread;

export const pollsFor = (minutes: number): number =>
  Math.max(1, Math.floor((minutes * 60) / POLL_S));

/**
 * Adds one check. `log` is null when the log command failed. The first log that is read also holds
 * errors from before the deploy, so it only sets what is new from then on.
 */
export function addCheck(
  t: WatchTally,
  healthy: boolean | null,
  log: string | null,
  pattern: RegExp,
): WatchTally {
  const errors = new Set((log ?? "").split("\n").filter((l) => pattern.test(l)));
  const { seen } = t;
  const fresh = seen ? [...errors].filter((l) => !seen.has(l)).length : 0;
  return {
    checks: t.checks + 1,
    healthFailures: t.healthFailures + (healthy === false ? 1 : 0),
    logErrors: t.logErrors + fresh,
    unread: t.unread + (log === null ? 1 : 0),
    downNow: healthy === false,
    seen: log === null ? seen : new Set([...(seen ?? []), ...errors]),
  };
}

export interface Broken {
  readonly why: string;
  /** The deploy itself showed the errors. False when mostly the log command failed. */
  readonly proven: boolean;
}

/** Why the deploy fails, or null. A service that is down at the end fails below the limit too. */
export function brokenDeploy(t: WatchTally, plan: WatchPlan, over: boolean): Broken | null {
  const n = errorsIn(t);
  const unread = t.unread > 0 ? `, ${t.unread} failed log_cmd` : "";
  const found = `${t.healthFailures} failed health check(s), ${t.logErrors} log error(s)${unread}`;
  const down = over && t.downNow;
  const proven = n - t.unread >= plan.maxErrors || down;
  if (n >= plan.maxErrors) {
    return { why: `${n} error(s) in ${t.checks} check(s): ${found}`, proven };
  }
  return down ? { why: `the last health check failed (${found})`, proven } : null;
}
