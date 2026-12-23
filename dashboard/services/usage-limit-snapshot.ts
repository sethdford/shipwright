import type { DaemonEvent } from "../types/index.js";

/** The daemon's Claude usage-limit pause (#119), as its `daemon:events` journal last left it. */
export interface UsageLimitSnapshot {
  readonly state: "running" | "paused_usage_limit" | "stopped_usage_limit";
  readonly since: string | null;
  readonly resume_at: string | null;
  readonly hit_count: number;
  readonly max_resumes: number | null;
  readonly snippet: string | null;
}

const STATE_OF: Readonly<Record<string, UsageLimitSnapshot["state"]>> = {
  "daemon.usage_limit_paused": "paused_usage_limit",
  "daemon.usage_limit_stopped": "stopped_usage_limit",
  "daemon.usage_limit_resumed": "running",
  "daemon.usage_limit_cleared": "running",
};

/** The journal types that change the pause; the dashboard looks the newest one up directly. */
export const USAGE_LIMIT_EVENT_TYPES: readonly string[] = Object.keys(STATE_OF);

const text = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" ? v : null);

/**
 * Every usage-limit event carries the count, so the last one is enough. `latest` is that event read
 * on its own, so a pause or stop still shows when the recent `events` window no longer holds it.
 */
export function evaluateUsageLimit(
  events: readonly DaemonEvent[],
  latest: DaemonEvent | null = null,
): UsageLimitSnapshot {
  const last = [...events].reverse().find((e) => e.type in STATE_OF) ?? latest ?? undefined;
  const state = last ? (STATE_OF[last.type] ?? "running") : "running";
  const cleared = !last || last.type === "daemon.usage_limit_cleared";
  const held = state !== "running";
  return {
    state,
    since: held && last ? last.ts : null,
    resume_at: held ? text(last?.resume_at) : null,
    hit_count: cleared ? 0 : (num(last?.hit_count) ?? 0),
    max_resumes: num(last?.max_resumes),
    snippet: cleared ? null : text(last?.snippet),
  };
}
