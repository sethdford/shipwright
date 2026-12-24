import { beforeEach, describe, expect, it } from "vitest";
import { describeUsageLimit, syncDaemonBadgeFromFleet } from "./factory-panels";

const pause = {
  state: "paused_usage_limit" as const,
  since: "2026-12-23T16:00:00.000Z",
  resume_at: "2026-12-23T20:00:00.000Z",
  hit_count: 3,
  max_resumes: 20,
  snippet: "5-hour limit reached – resets 8pm (UTC)",
};

describe("usage-limit badge", () => {
  beforeEach(() => {
    document.body.innerHTML = '<span id="daemon-status-badge"></span>';
  });

  it("says nothing while the daemon runs", () => {
    expect(describeUsageLimit({ ...pause, state: "running" })).toBeNull();
    expect(describeUsageLimit(undefined)).toBeNull();
  });

  it("shows a pause with its count, and the snippet as the title", () => {
    syncDaemonBadgeFromFleet({ daemon: { running: true }, usageLimit: pause });
    const badge = document.getElementById("daemon-status-badge") as HTMLElement;
    expect(badge.dataset.state).toBe("paused_usage_limit");
    expect(badge.textContent).toContain("Usage limit: paused until");
    expect(badge.textContent).toContain("(3/20)");
    expect(badge.title).toBe(pause.snippet);
  });

  it("shows a stop, and what lifts it", () => {
    const stop = { ...pause, state: "stopped_usage_limit" as const, resume_at: null, hit_count: 21 };
    syncDaemonBadgeFromFleet({ daemon: { running: true }, usageLimit: stop });
    const badge = document.getElementById("daemon-status-badge") as HTMLElement;
    expect(badge.dataset.state).toBe("stopped_usage_limit");
    expect(badge.textContent).toContain("stopped (21/20)");
    expect(badge.textContent).toContain("shipwright resume");
  });
});
