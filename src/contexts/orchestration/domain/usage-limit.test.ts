import { describe, expect, test } from "bun:test";
import {
  detectUsageLimit,
  NO_USAGE_LIMIT,
  onUsageLimitHit,
  parseUsageLimitReset,
  usageLimitAfter,
  usageLimitBackoffMs,
  usageLimitBlocks,
} from "./usage-limit";

const NOW = Date.parse("2026-10-14T12:00:00Z");
const HOUR = 3600 * 1000;

describe("detectUsageLimit", () => {
  test.each([
    "Claude AI usage limit: 5-hour limit reached – resets 3pm (UTC)",
    "Session limit reached ∙ resets 3pm (UTC)",
    "Weekly limit reached ∙ resets Mon 9am",
    "Claude AI usage limit reached|1792000000",
    "You've hit your session limit · resets 4pm (UTC)",
  ])("sees the usage limit in %p", (text) => {
    expect(detectUsageLimit(`step 3 of 9\n${text}\nexit 1`, NOW)?.snippet).toBe(text);
  });

  test.each([
    "rate_limit_error: HTTP 429 too many requests",
    "API Error: 429 rate limit reached",
    "Your credit balance is too low",
    "Prompt is too long: context limit reached",
    "tests failed: 3 errors",
  ])("does not take %p for the usage limit", (text) => {
    expect(detectUsageLimit(text, NOW)).toBeNull();
  });

  test("keeps the snippet short", () => {
    const hit = detectUsageLimit(`5-hour limit reached ${"x".repeat(500)}`, NOW);
    expect(hit?.snippet.length).toBe(200);
  });
});

describe("parseUsageLimitReset", () => {
  test("reads a reset later today in UTC", () => {
    expect(parseUsageLimitReset("resets 3pm (UTC)", NOW)).toBe(NOW + 3 * HOUR);
  });

  test("a reset time already past today means tomorrow", () => {
    expect(parseUsageLimitReset("resets 9:30am (UTC)", NOW)).toBe(NOW + 21.5 * HOUR);
  });

  test("reads a named time zone", () => {
    // 3pm in Berlin (CEST, UTC+2) on 14 October is 13:00 UTC.
    expect(parseUsageLimitReset("resets 3pm (Europe/Berlin)", NOW)).toBe(NOW + HOUR);
    expect(parseUsageLimitReset("resets 8am (America/Los_Angeles)", NOW)).toBe(NOW + 3 * HOUR);
  });

  test("reads the CLI's epoch form", () => {
    expect(parseUsageLimitReset("usage limit reached|1792000000", NOW)).toBe(1_792_000_000_000);
  });

  test.each([
    "5-hour limit reached",
    "resets 3pm",
    "resets 3pm (Mars/Olympus)",
    "resets 13pm (UTC)",
    "resets Mon 9am (UTC)",
    "usage limit reached|1000000000",
  ])("gives no time for %p", (text) => {
    expect(parseUsageLimitReset(text, NOW)).toBeNull();
  });
});

describe("usage-limit transitions", () => {
  const at = { nowMs: NOW, maxResumes: 2, backoffMs: HOUR };

  test("a hit with a reset pauses until the reset", () => {
    const s = onUsageLimitHit(NO_USAGE_LIMIT, { snippet: "x", resetAtMs: NOW + 3 * HOUR }, at);
    expect(s).toMatchObject({
      phase: "paused_usage_limit",
      hitCount: 1,
      resumeAtMs: NOW + 3 * HOUR,
    });
    expect(usageLimitBlocks(s)).toBe(true);
    expect(usageLimitAfter(s, NOW + 3 * HOUR - 1)).toBe(s);
    expect(usageLimitAfter(s, NOW + 3 * HOUR)).toMatchObject({ phase: "running", hitCount: 1 });
  });

  test("runs that end on the same limit during the pause do not count again", () => {
    const first = onUsageLimitHit(NO_USAGE_LIMIT, { snippet: "a", resetAtMs: NOW + HOUR }, at);
    const second = onUsageLimitHit(first, { snippet: "b", resetAtMs: NOW + 2 * HOUR }, at);
    expect(second).toMatchObject({ hitCount: 1, resumeAtMs: NOW + 2 * HOUR, snippet: "b" });
    const third = onUsageLimitHit(second, { snippet: "c", resetAtMs: NOW + HOUR }, at);
    expect(third.resumeAtMs).toBe(NOW + 2 * HOUR);
  });

  test("a hit without a reset pauses for the backoff", () => {
    const s = onUsageLimitHit(NO_USAGE_LIMIT, { snippet: "x", resetAtMs: null }, at);
    expect(s.resumeAtMs).toBe(NOW + HOUR);
  });

  test("past max resumes the daemon stops, and time does not end that", () => {
    let s = NO_USAGE_LIMIT;
    for (let i = 0; i < 3; i++) {
      s = usageLimitAfter(s, NOW + 1000 * HOUR);
      s = onUsageLimitHit(s, { snippet: "x", resetAtMs: null }, at);
    }
    expect(s).toMatchObject({ phase: "stopped_usage_limit", hitCount: 3, resumeAtMs: null });
    expect(usageLimitAfter(s, NOW + 1000 * HOUR)).toBe(s);
  });

  test("the backoff follows the poll interval within 15 minutes and 5 hours", () => {
    expect(usageLimitBackoffMs(60)).toBe(HOUR);
    expect(usageLimitBackoffMs(1)).toBe(HOUR / 4);
    expect(usageLimitBackoffMs(3600)).toBe(5 * HOUR);
  });
});
