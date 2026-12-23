import { describe, expect, test } from "bun:test";
import { detectUsageLimit } from "./usage-limit";
import { resumeTime } from "./usage-limit-pause";

const NOW = Date.UTC(2026, 11, 23, 16, 0); // 2026-12-23 16:00 UTC

describe("detectUsageLimit", () => {
  test("an undated reset that has passed today is tomorrow", () => {
    const hit = detectUsageLimit("5-hour limit reached – resets 3pm (UTC)", NOW);
    expect(hit?.resumeAt).toBe("2026-12-24T15:00:00.000Z");
  });

  test("a failure read just after its reset does not wait for tomorrow's", () => {
    const text = "5-hour limit reached – resets 3pm (UTC)";
    for (const late of [0, 40_000, 20 * 60_000]) {
      const now = Date.UTC(2026, 11, 23, 15, 0) + late;
      const hit = detectUsageLimit(text, now);
      expect(hit?.resumeAt).toBe("2026-12-23T15:00:00.000Z");
      // Past already, so the daemon tries again after the fallback and not a day later.
      expect(hit && resumeTime(hit, now, 1800)).toBe(new Date(now + 1_800_000).toISOString());
    }
  });

  test("a dated reset reads with a comma or with 'at'", () => {
    const want = "2027-01-02T20:00:00.000Z";
    for (const when of ["Jan 2, 3pm", "Jan 2 at 3pm", "January 2, 3:00 pm"]) {
      const hit = detectUsageLimit(`weekly limit reached · resets ${when} (America/New_York)`, NOW);
      expect(hit?.resumeAt).toBe(want);
    }
    expect(detectUsageLimit("weekly limit reached · resets Foo 2, 3pm (UTC)", NOW)?.resumeAt).toBe(
      null,
    );
  });

  test("an undated reset still ahead today is today", () => {
    const hit = detectUsageLimit("5-hour limit reached ∙ resets 9:30pm (UTC)", NOW);
    expect(hit?.resumeAt).toBe("2026-12-23T21:30:00.000Z");
  });

  test("a named zone is converted to UTC, with its daylight-saving offset", () => {
    const winter = detectUsageLimit("hit your limit · resets 3pm (America/New_York)", NOW);
    expect(winter?.resumeAt).toBe("2026-12-23T20:00:00.000Z");
    const july = Date.UTC(2026, 6, 1, 12, 0);
    const summer = detectUsageLimit("hit your limit · resets 3pm (America/New_York)", july);
    expect(summer?.resumeAt).toBe("2026-07-01T19:00:00.000Z");
  });

  test("a December reset read in January is not pushed a year ahead", () => {
    const jan = Date.UTC(2027, 0, 2, 0, 0);
    const hit = detectUsageLimit("You've hit your weekly limit · resets Dec 25, 12am (UTC)", jan);
    expect(hit?.resumeAt).toBe("2027-12-25T00:00:00.000Z");
    const boxing = Date.UTC(2026, 11, 26, 0, 0);
    const late = detectUsageLimit("weekly limit reached · resets Dec 25, 12am (UTC)", boxing);
    expect(late?.resumeAt).toBe("2026-12-25T00:00:00.000Z");
  });

  test("the epoch form older CLIs print is read as seconds", () => {
    const hit = detectUsageLimit("Claude AI usage limit reached|1766620800", NOW);
    expect(hit?.resumeAt).toBe(new Date(1766620800 * 1000).toISOString());
  });

  test("an unknown zone or a time with no zone gives no reset time", () => {
    expect(detectUsageLimit("usage limit reached, resets 3pm (Mars/Olympus)", NOW)?.resumeAt).toBe(
      null,
    );
    expect(detectUsageLimit("usage limit reached. Your limit will reset at 3pm", NOW)).toEqual({
      resumeAt: null,
      snippet: "usage limit reached. Your limit will reset at 3pm",
    });
  });

  test("the snippet is the matching line, cut down", () => {
    const log = `building...\n${"x".repeat(300)} 5-hour limit reached – resets 3pm (UTC)\nbye`;
    const hit = detectUsageLimit(log, NOW);
    expect(hit?.snippet.length).toBeLessThanOrEqual(200);
    expect(hit?.snippet).toContain("5-hour limit reached");
  });

  test.each([
    "You've hit your rate limit",
    "hit your context limit",
    "You've hit your monthly spend limit",
    "Credit balance is too low",
    "API Error: 429 rate_limit_error",
  ])("%p is not a usage limit", (text) => {
    expect(detectUsageLimit(text, NOW)).toBeNull();
  });
});
