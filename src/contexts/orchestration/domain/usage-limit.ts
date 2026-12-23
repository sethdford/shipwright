import { anyOf } from "../../../shared/kernel/text";

// Claude session/usage window limits (#119): "5-hour limit reached – resets 3pm (UTC)",
// "You've hit your weekly limit · resets Dec 25, 12am (UTC)", "Claude usage limit reached".
// Credit balance, spend limits, 429/rate limits, overload and context length are not usage limits.
const USAGE_LIMIT = anyOf(
  [
    /\b\d{1,2}[- ]hour limit reached/,
    /\bhit your (?:(?!rate\b|context\b|token\b|spend\b|spending\b|credit\b)[\w-]+ ){0,3}limit\b/,
    /\b(?:usage|session|weekly|daily|opus|sonnet) limit (?:reached|hit)\b/,
  ],
  "i",
);

// "resets 3pm (UTC)", "resets Dec 25, 12am (UTC)", "reset at 9:30pm (Europe/London)".
const RESET_AT = /\bresets? (?:at )?([^()]{1,40})\(([^()]{1,64})\)/i;
const RESET_DATE = /^([a-z]{3})[a-z]*\.? (\d{1,2})\b/i;
const RESET_CLOCK = /\b(\d{1,2})(?::(\d{2}))? ?(am|pm)?$/i;
// Older CLIs print the reset as epoch seconds: "Claude AI usage limit reached|1766620800".
const RESET_EPOCH = /limit reached\|(\d{10})\b/i;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const SNIPPET_MAX = 200;
const DAY_MS = 86_400_000;
/** The daemon reads a failure up to a poll or so after it: an hour this far past is not tomorrow's. */
const JUST_PASSED_MS = 3_600_000;

export interface UsageLimitHit {
  /** ISO time the window resets, or null when the message gives none (the fallback applies). */
  readonly resumeAt: string | null;
  /** The line that carried the limit, cut down for status and notifications. */
  readonly snippet: string;
}

/** Finds a Claude session/usage window limit in agent output. Pure apart from the `now` default. */
export function detectUsageLimit(text: string, now: number = Date.now()): UsageLimitHit | null {
  const m = USAGE_LIMIT.exec(text);
  if (!m) return null;
  return { resumeAt: resetTime(text, now), snippet: snippetAt(text, m.index) };
}

function snippetAt(text: string, at: number): string {
  const start = text.lastIndexOf("\n", at) + 1;
  const end = text.indexOf("\n", at);
  const line = text.slice(start, end === -1 ? text.length : end).trim();
  if (line.length <= SNIPPET_MAX) return line;
  const from = Math.max(0, at - start - 40);
  return `${line.slice(from, from + SNIPPET_MAX - 1)}…`;
}

function resetTime(text: string, now: number): string | null {
  const epoch = RESET_EPOCH.exec(text);
  if (epoch?.[1]) return new Date(Number(epoch[1]) * 1000).toISOString();
  const m = RESET_AT.exec(text.replace(/\s+/g, " "));
  const when = m?.[1]?.trim() ?? "";
  const zone = m?.[2]?.trim();
  const clock = RESET_CLOCK.exec(when);
  const hour = clock ? hourOf(Number(clock[1]), clock[3]) : null;
  if (hour === null || !zone) return null;
  const at = { hour, minute: Number(clock?.[2] ?? 0), zone };
  const ms = onDayOf(when, at, now);
  return ms === null ? null : new Date(ms).toISOString();
}

function onDayOf(when: string, at: WallTime, now: number): number | null {
  const date = RESET_DATE.exec(when);
  if (!date) return nextDaily(now, at);
  const month = MONTHS.indexOf(date[1]?.toLowerCase() ?? "");
  return month === -1 ? null : onDate(now, month, Number(date[2]), at);
}

function hourOf(hour: number, meridiem: string | undefined): number | null {
  if (!meridiem) return hour <= 23 ? hour : null;
  if (hour < 1 || hour > 12) return null;
  const pm = meridiem.toLowerCase() === "pm";
  return (hour % 12) + (pm ? 12 : 0);
}

interface WallTime {
  readonly hour: number;
  readonly minute: number;
  readonly zone: string;
}

/** A dated reset: this year, or next year if that date is well past (a Dec reset read in Jan). */
function onDate(now: number, month: number, day: number, at: WallTime): number | null {
  const year = new Date(now).getUTCFullYear();
  const thisYear = zonedToUtc(year, month, day, at);
  if (thisYear === null || thisYear >= now - 2 * DAY_MS) return thisYear;
  return zonedToUtc(year + 1, month, day, at);
}

/** An undated reset: the next time the zone's clock shows that hour, or the one that just passed. */
function nextDaily(now: number, at: WallTime): number | null {
  const today = wallParts(now, at.zone);
  if (!today) return null;
  const first = zonedToUtc(today.year, today.month, today.day, at);
  if (first === null || first > now - JUST_PASSED_MS) return first;
  return zonedToUtc(today.year, today.month, today.day + 1, at);
}

interface WallParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

function wallParts(utcMs: number, zone: string): WallParts | null {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    }).formatToParts(new Date(utcMs));
  } catch {
    return null; // not an IANA zone the runtime knows: no guess, the fallback applies
  }
  const get = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((p) => p.type === type)?.value);
  return {
    year: get("year"),
    month: get("month") - 1,
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
    second: get("second"),
  };
}

function offsetMs(utcMs: number, zone: string): number | null {
  const w = wallParts(utcMs, zone);
  if (!w) return null;
  const wall = Date.UTC(w.year, w.month, w.day, w.hour, w.minute, w.second);
  return wall - Math.floor(utcMs / 1000) * 1000;
}

/** The UTC instant at which `zone`'s clock reads the given wall time (DST-aware). */
function zonedToUtc(year: number, month: number, day: number, at: WallTime): number | null {
  const guess = Date.UTC(year, month, day, at.hour, at.minute);
  const first = offsetMs(guess, at.zone);
  if (first === null) return null;
  const second = offsetMs(guess - first, at.zone);
  return second === null ? null : guess - second;
}
