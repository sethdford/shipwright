import type { DaemonEvent } from "./daemon-metrics";

export interface AlertLimits {
  /** How many of the last issues count. */
  readonly degradationWindow: number;
  readonly cfrThreshold: number;
  readonly successThreshold: number;
}

export interface QualityDrop {
  readonly failedPct: number;
  readonly successPct: number;
  readonly why: string;
}

/** True when the daemon is done with an issue: it shipped, or no further try comes. */
const isFinal = (e: DaemonEvent): boolean =>
  e.type === "daemon.reap" &&
  (e.result === "success" || (e.result === "failure" && e.decision !== "retry"));

/** How many of the last issues shipped. All of them while there are too few to tell. */
export function successPct(events: readonly DaemonEvent[], window: number): number {
  const last = events.filter(isFinal).slice(-window);
  if (last.length < window) return 100;
  return Math.round((last.filter((e) => e.result === "success").length / last.length) * 100);
}

/** Whether too many of the last issues failed. */
export function qualityDrop(
  events: readonly DaemonEvent[],
  limits: AlertLimits,
): QualityDrop | null {
  const shippedPct = successPct(events, limits.degradationWindow);
  const failedPct = 100 - shippedPct;
  if (failedPct <= limits.cfrThreshold && shippedPct >= limits.successThreshold) return null;
  const last = events.filter(isFinal).slice(-limits.degradationWindow);
  const issues = last.filter((e) => e.result === "failure").map((e) => `#${e.issue ?? "?"}`);
  return {
    failedPct,
    successPct: shippedPct,
    why: `${issues.length} of the last ${last.length} issues failed (${issues.join(", ")})`,
  };
}
