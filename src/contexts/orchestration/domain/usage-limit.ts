/**
 * Claude's session/usage window limit ("5-hour limit reached – resets 3pm (UTC)"): while it holds,
 * no pipeline can do anything, so the daemon pauses dispatch until the reset and then goes on.
 * Only that limit counts here: a 429 rate limit, credit exhaustion or a context limit does not.
 */

export const PAUSED_USAGE_LIMIT = "paused_usage_limit";
export const STOPPED_USAGE_LIMIT = "stopped_usage_limit";

export type UsageLimitPhase = "running" | typeof PAUSED_USAGE_LIMIT | typeof STOPPED_USAGE_LIMIT;

export interface UsageLimitState {
  readonly phase: UsageLimitPhase;
  readonly hitCount: number;
  readonly pausedSinceMs: number | null;
  readonly resumeAtMs: number | null;
  readonly snippet: string;
}

export const NO_USAGE_LIMIT: UsageLimitState = {
  phase: "running",
  hitCount: 0,
  pausedSinceMs: null,
  resumeAtMs: null,
  snippet: "",
};

/** What one failed run said about the limit. */
export interface UsageLimitHit {
  readonly snippet: string;
  /** When Claude said the window resets; null when it did not say or could not be read. */
  readonly resetAtMs: number | null;
}

const SNIPPET_MAX = 200;
const DAY_MS = 24 * 3600 * 1000;
const MIN_BACKOFF_MS = 15 * 60 * 1000;
const MAX_BACKOFF_MS = 5 * 3600 * 1000;
const POLLS_OF_BACKOFF = 60;

const LIMIT_PATTERNS: readonly RegExp[] = [
  /\b(?:\d+-hour|session|usage|weekly|opus|sonnet)\s+limit\s+reached\b/i,
  /\bhit your (?:\d+-hour |session |usage |weekly )?limit\b/i,
];
const EPOCH_RESET = /limit reached\|(\d{10})\b/i;
const CLOCK_RESET =
  /\bresets?\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b(?:\s*\(([^)\n]{1,40})\))?/i;
const UTC_NAMES = new Set(["utc", "gmt", "z", "etc/utc"]);

/** How long a pause lasts when Claude gave no reset time: some polls, within 15 minutes..5 hours. */
export function usageLimitBackoffMs(pollIntervalSec: number): number {
  return Math.min(
    MAX_BACKOFF_MS,
    Math.max(MIN_BACKOFF_MS, pollIntervalSec * POLLS_OF_BACKOFF * 1000),
  );
}

/** The time-zone offset of `zone` at `ms`, in ms; throws RangeError on an unknown zone. */
function zoneOffsetMs(ms: number, zone: string): number {
  if (UTC_NAMES.has(zone.toLowerCase())) return 0;
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    ...{ year: "numeric", month: "numeric", day: "numeric" },
    ...{ hour: "numeric", minute: "numeric", second: "numeric" },
  });
  const part = (type: string): number =>
    Number(fmt.formatToParts(ms).find((p) => p.type === type)?.value ?? 0);
  const wall = Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"));
  return wall - (ms - (ms % 60_000));
}

/** The first instant after `nowMs` when the clock in `zone` shows `hour:minute`. */
function nextWallClock(nowMs: number, hour: number, minute: number, zone: string): number {
  const local = new Date(nowMs + zoneOffsetMs(nowMs, zone));
  for (let day = 0; day <= 1; day++) {
    const wall = Date.UTC(
      local.getUTCFullYear(),
      local.getUTCMonth(),
      local.getUTCDate() + day,
      hour,
      minute,
    );
    const at = wall - zoneOffsetMs(wall - zoneOffsetMs(wall, zone), zone);
    if (at > nowMs) return at;
  }
  return nowMs + DAY_MS;
}

function to24h(hour: number, meridiem: string | undefined): number | null {
  if (!meridiem) return hour <= 23 ? hour : null;
  if (hour < 1 || hour > 12) return null;
  return (hour % 12) + (meridiem.toLowerCase() === "pm" ? 12 : 0);
}

/**
 * Reads "resets 3pm (UTC)", "resets 10:30am (Europe/Berlin)" or the CLI's "limit reached|<epoch>".
 * A time without a zone is not trusted: whose clock it means is unknown, so the backoff applies.
 */
export function parseUsageLimitReset(text: string, nowMs: number): number | null {
  const epoch = EPOCH_RESET.exec(text);
  if (epoch?.[1]) {
    const at = Number(epoch[1]) * 1000;
    return at > nowMs ? at : null;
  }
  const clock = CLOCK_RESET.exec(text);
  if (!clock?.[1] || !clock[4] || (!clock[2] && !clock[3])) return null;
  const hour = to24h(Number(clock[1]), clock[3]);
  const minute = clock[2] ? Number(clock[2]) : 0;
  if (hour === null || minute > 59) return null;
  try {
    return nextWallClock(nowMs, hour, minute, clock[4].trim());
  } catch {
    return null;
  }
}

/** Null unless `text` carries Claude's session/usage window limit message. */
export function detectUsageLimit(text: string, nowMs: number): UsageLimitHit | null {
  const line = text.split("\n").find((l) => LIMIT_PATTERNS.some((p) => p.test(l)));
  if (line === undefined) return null;
  const snippet = line.trim().slice(0, SNIPPET_MAX);
  return { snippet, resetAtMs: parseUsageLimitReset(line, nowMs) };
}

/**
 * One more hit: pause until the reset (or the backoff), or stop for good past `maxResumes`.
 * Runs that were already going when the limit came are the same hit: they may move the resume
 * later, but do not count again.
 */
export function onUsageLimitHit(
  state: UsageLimitState,
  hit: UsageLimitHit,
  at: { readonly nowMs: number; readonly maxResumes: number; readonly backoffMs: number },
): UsageLimitState {
  if (state.phase === STOPPED_USAGE_LIMIT) return state;
  if (state.phase === PAUSED_USAGE_LIMIT) {
    const later = Math.max(state.resumeAtMs ?? 0, hit.resetAtMs ?? at.nowMs + at.backoffMs);
    return { ...state, resumeAtMs: later, snippet: hit.snippet };
  }
  const hitCount = state.hitCount + 1;
  const base = { hitCount, pausedSinceMs: at.nowMs, snippet: hit.snippet };
  if (hitCount > at.maxResumes) return { ...base, phase: STOPPED_USAGE_LIMIT, resumeAtMs: null };
  const resumeAtMs = hit.resetAtMs ?? at.nowMs + at.backoffMs;
  return { ...base, phase: PAUSED_USAGE_LIMIT, resumeAtMs };
}

/** A pause whose time has come ends; the count of hits stays, so the cap still holds. */
export function usageLimitAfter(state: UsageLimitState, nowMs: number): UsageLimitState {
  if (state.phase !== PAUSED_USAGE_LIMIT) return state;
  if (state.resumeAtMs !== null && nowMs < state.resumeAtMs) return state;
  return { ...state, phase: "running", pausedSinceMs: null, resumeAtMs: null };
}

export const usageLimitBlocks = (state: UsageLimitState): boolean => state.phase !== "running";
