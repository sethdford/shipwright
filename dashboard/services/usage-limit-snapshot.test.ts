import { describe, expect, it } from "vitest";
import { evaluateUsageLimit } from "./usage-limit-snapshot.js";

const at = "2026-12-23T16:00:00.000Z";
const paused = {
  ts: at,
  type: "daemon.usage_limit_paused",
  resume_at: "2026-12-23T20:00:00.000Z",
  hit_count: 2,
  max_resumes: 20,
  snippet: "5-hour limit reached – resets 8pm (UTC)",
};

describe("evaluateUsageLimit", () => {
  it("is running with no usage-limit events", () => {
    expect(evaluateUsageLimit([{ ts: at, type: "daemon.poll" }])).toMatchObject({
      state: "running",
      hit_count: 0,
    });
  });

  it("shows a pause with its resume time, count and snippet", () => {
    expect(evaluateUsageLimit([paused, { ts: at, type: "daemon.poll" }])).toEqual({
      state: "paused_usage_limit",
      since: at,
      resume_at: "2026-12-23T20:00:00.000Z",
      hit_count: 2,
      max_resumes: 20,
      snippet: "5-hour limit reached – resets 8pm (UTC)",
    });
  });

  it("keeps the count after a resume, and drops it when an operator clears a stop", () => {
    const resumed = { ts: at, type: "daemon.usage_limit_resumed", hit_count: 2 };
    expect(evaluateUsageLimit([paused, resumed])).toMatchObject({ state: "running", hit_count: 2 });
    const stopped = { ...paused, type: "daemon.usage_limit_stopped", resume_at: null, hit_count: 21 };
    expect(evaluateUsageLimit([stopped])).toMatchObject({ state: "stopped_usage_limit", hit_count: 21 });
    const cleared = { ts: at, type: "daemon.usage_limit_cleared", hit_count: 21 };
    expect(evaluateUsageLimit([stopped, cleared])).toMatchObject({ state: "running", hit_count: 0 });
  });
});
