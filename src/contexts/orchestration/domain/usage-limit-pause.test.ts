import { describe, expect, test } from "bun:test";
import {
  decideUsageLimit,
  describeUsageLimit,
  foldUsageLimit,
  resumeDue,
  resumeTime,
  USAGE_LIMIT_RUNNING,
} from "./usage-limit-pause";

const NOW = Date.parse("2026-12-23T16:00:00Z");
const CFG = { usageLimitMaxResumes: 2, usageLimitFallbackS: 1800 };
const hit = (resumeAt: string | null) => ({ resumeAt, snippet: "5-hour limit reached" });

describe("usage-limit pause policy", () => {
  test("the named reset is used; none, a past one or a misread one falls back", () => {
    expect(resumeTime(hit("2026-12-23T18:00:00.000Z"), NOW, 1800)).toBe("2026-12-23T18:00:00.000Z");
    const fallback = "2026-12-23T16:30:00.000Z";
    expect(resumeTime(hit(null), NOW, 1800)).toBe(fallback);
    expect(resumeTime(hit("2026-12-23T15:00:00.000Z"), NOW, 1800)).toBe(fallback);
    expect(resumeTime(hit("2027-03-01T00:00:00.000Z"), NOW, 1800)).toBe(fallback);
  });

  test("pauses count once each, and the one past the maximum is a stop", () => {
    const first = decideUsageLimit(USAGE_LIMIT_RUNNING, hit(null), NOW, CFG);
    expect(first).toMatchObject({ kind: "pause", view: { hitCount: 1 } });
    expect(decideUsageLimit(first.view, hit(null), NOW, CFG).kind).toBe("already");
    const resumed = { ...USAGE_LIMIT_RUNNING, hitCount: 2 };
    const third = decideUsageLimit(resumed, hit(null), NOW, CFG);
    expect(third).toMatchObject({
      kind: "stop",
      view: { state: "stopped_usage_limit", hitCount: 3 },
    });
    expect(resumeDue(third.view, NOW + 86_400_000 * 365)).toBe(false);
    expect(describeUsageLimit(third.view, 2)).toContain("shipwright resume");
  });

  test("the journal fold keeps the count across resumes and restarts, until cleared", () => {
    const at = "2026-12-23T16:00:00.000Z";
    const paused = {
      type: "daemon.usage_limit_paused",
      at,
      data: { hit_count: 1, resume_at: at, snippet: "s" },
    };
    const resumed = { type: "daemon.usage_limit_resumed", at, data: { hit_count: 1 } };
    const started = { type: "daemon.started", at, data: {} };
    expect(foldUsageLimit([paused])).toMatchObject({ state: "paused_usage_limit", resumeAt: at });
    expect(foldUsageLimit([paused, resumed, started])).toMatchObject({
      state: "running",
      hitCount: 1,
    });
    const stopped = { type: "daemon.usage_limit_stopped", at, data: { hit_count: 2 } };
    expect(foldUsageLimit([paused, resumed, stopped, started]).state).toBe("stopped_usage_limit");
    const cleared = { type: "daemon.usage_limit_cleared", at, data: {} };
    expect(foldUsageLimit([paused, stopped, cleared])).toEqual(USAGE_LIMIT_RUNNING);
  });
});
