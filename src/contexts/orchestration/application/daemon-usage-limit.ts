import type { JournalEntry } from "../../../shared/kernel/durability";
import type { DaemonPorts } from "../daemon-ports";
import type { DaemonConfig } from "../domain/daemon-config";
import type { DaemonUsageLimitView } from "../domain/daemon-render";
import {
  NO_USAGE_LIMIT,
  onUsageLimitHit,
  PAUSED_USAGE_LIMIT,
  STOPPED_USAGE_LIMIT,
  type UsageLimitHit,
  type UsageLimitState,
  usageLimitAfter,
  usageLimitBackoffMs,
} from "../domain/usage-limit";
import { appendDaemonEvent, DAEMON_EVENTS_STREAM } from "./daemon-journal";

export const USAGE_LIMIT_PAUSED_EVENT = "daemon.usage_limit.paused";
export const USAGE_LIMIT_STOPPED_EVENT = "daemon.usage_limit.stopped";
export const USAGE_LIMIT_RESUMED_EVENT = "daemon.usage_limit.resumed";
export const USAGE_LIMIT_EVENTS: readonly string[] = [
  USAGE_LIMIT_PAUSED_EVENT,
  USAGE_LIMIT_STOPPED_EVENT,
  USAGE_LIMIT_RESUMED_EVENT,
];

const isoOrNull = (ms: number | null): string | null =>
  ms === null ? null : new Date(ms).toISOString();

/** Records a usage-limit hit: the daemon pauses, or stops for good past usage_limit_max_resumes. */
export async function enterUsageLimit(
  ports: DaemonPorts,
  config: DaemonConfig,
  before: UsageLimitState,
  hit: UsageLimitHit,
  say: (line: string) => void = () => {},
): Promise<UsageLimitState> {
  const nowMs = ports.now();
  const maxResumes = config.usageLimitMaxResumes;
  const backoffMs = usageLimitBackoffMs(config.pollInterval);
  const next = onUsageLimitHit(before, hit, { nowMs, maxResumes, backoffMs });
  if (next === before) return before;
  const stopped = next.phase === STOPPED_USAGE_LIMIT;
  await appendDaemonEvent(
    ports.durability,
    stopped ? USAGE_LIMIT_STOPPED_EVENT : USAGE_LIMIT_PAUSED_EVENT,
    new Date(nowMs).toISOString(),
    {
      state: next.phase,
      hit_count: next.hitCount,
      max_resumes: maxResumes,
      paused_since: isoOrNull(next.pausedSinceMs),
      resume_at: isoOrNull(next.resumeAtMs),
      snippet: next.snippet,
    },
  );
  say(
    stopped
      ? `Claude usage limit hit ${next.hitCount} times, over usage_limit_max_resumes (${maxResumes}): not taking new issues until the daemon restarts`
      : `Claude usage limit: not taking new issues until ${isoOrNull(next.resumeAtMs)}`,
  );
  return next;
}

/** Ends a pause whose reset time has come, so that the next claim triages the queue afresh. */
export async function checkUsageLimit(
  ports: DaemonPorts,
  before: UsageLimitState,
  say: (line: string) => void = () => {},
): Promise<UsageLimitState> {
  const after = usageLimitAfter(before, ports.now());
  if (after === before) return before;
  const at = new Date(ports.now()).toISOString();
  await appendDaemonEvent(ports.durability, USAGE_LIMIT_RESUMED_EVENT, at, {
    hit_count: after.hitCount,
  });
  say("Claude usage limit has reset: taking new issues again");
  return after;
}

const lastUsageEvent = (rows: readonly JournalEntry[]): JournalEntry | undefined =>
  rows.findLast((row) => USAGE_LIMIT_EVENTS.includes(row.type));

const numberOr = (value: unknown, otherwise: number): number =>
  typeof value === "number" && Number.isFinite(value) ? value : otherwise;

const msOrNull = (value: unknown): number | null => {
  const ms = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(ms) ? ms : null;
};

/** The usage-limit pause or stop the journal last recorded; null when the daemon is not held. */
export function usageLimitViewOf(rows: readonly JournalEntry[]): DaemonUsageLimitView | null {
  const last = lastUsageEvent(rows);
  if (!last || last.type === USAGE_LIMIT_RESUMED_EVENT) return null;
  const { data } = last;
  const stopped = last.type === USAGE_LIMIT_STOPPED_EVENT;
  return {
    state: stopped ? STOPPED_USAGE_LIMIT : PAUSED_USAGE_LIMIT,
    hitCount: numberOr(data.hit_count, 0),
    maxResumes: numberOr(data.max_resumes, 0),
    pausedSince: typeof data.paused_since === "string" ? data.paused_since : last.at,
    resumeAt: typeof data.resume_at === "string" ? data.resume_at : null,
    snippet: typeof data.snippet === "string" ? data.snippet : "",
  };
}

/**
 * A restarted daemon keeps a pause that still runs, so it does not spend a run on a limit it knew
 * of. A stop is ended by the restart itself: starting the daemon again is the person's answer.
 */
export async function restoreUsageLimit(ports: DaemonPorts): Promise<UsageLimitState> {
  const entries = await ports.durability.journal.read(DAEMON_EVENTS_STREAM);
  const view = usageLimitViewOf(entries.ok ? entries.value : []);
  if (view === null) return NO_USAGE_LIMIT;
  if (view.state === PAUSED_USAGE_LIMIT) {
    return {
      phase: PAUSED_USAGE_LIMIT,
      hitCount: view.hitCount,
      pausedSinceMs: msOrNull(view.pausedSince),
      resumeAtMs: msOrNull(view.resumeAt),
      snippet: view.snippet,
    };
  }
  const at = new Date(ports.now()).toISOString();
  await appendDaemonEvent(ports.durability, USAGE_LIMIT_RESUMED_EVENT, at, {
    hit_count: 0,
    reason: "daemon restarted",
  });
  return NO_USAGE_LIMIT;
}
