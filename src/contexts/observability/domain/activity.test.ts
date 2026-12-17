import { describe, expect, test } from "bun:test";
import {
  type ActivityEvent,
  activityEventIcon,
  computeActivityStats,
  formatActivityMessage,
  formatActivityTimestamp,
  latestEventPerAgent,
  matchesActivityFilter,
  parseActivityArgs,
  parseHistoryCutoffEpoch,
} from "./activity";

describe("activity domain", () => {
  test("parses subcommands, filters, help, and unknown commands", () => {
    expect(parseActivityArgs([])).toEqual({
      ok: true,
      kind: "run",
      request: { subcommand: "watch", filter: {} },
    });
    expect(parseActivityArgs(["history", "--type", "stage.*", "2h"])).toEqual({
      ok: true,
      kind: "run",
      request: { subcommand: "history", range: "2h", filter: { type: "stage.*" } },
    });
    expect(parseActivityArgs(["--help"])).toEqual({ ok: true, kind: "help" });
    expect(parseActivityArgs(["nonexistent-cmd"]).ok).toBe(false);
  });

  test("maps event icons, timestamps, messages, and filter wildcards", () => {
    expect(activityEventIcon("commit")).toBe("📦");
    expect(activityEventIcon("test.passed")).toBe("✅");
    expect(activityEventIcon("unknown_type")).toBe("•");
    expect(formatActivityTimestamp("2026-01-15T10:30:00Z")).toBe("2026-01-15 10:30:00");
    const ev: ActivityEvent = {
      ts: "2026-01-15T10:00:00Z",
      tsEpoch: 1_768_480_800,
      type: "stage.started",
      agent: "builder1",
      stage: "build",
      issue: "42",
    };
    expect(formatActivityMessage(ev)).toBe("Started build stage (issue #42)");
    expect(matchesActivityFilter(ev, { type: "stage.*", agent: "builder1" })).toBe(true);
    expect(matchesActivityFilter(ev, { stage: "test" })).toBe(false);
  });

  test("computes history cutoffs, stats, and latest event per agent", () => {
    const now = 1_768_500_000;
    expect(parseHistoryCutoffEpoch("all", now)).toBe(0);
    expect(parseHistoryCutoffEpoch("1h", now)).toBe(now - 3600);
    expect(parseHistoryCutoffEpoch("10m", now)).toBe(now - 600);
    const events: ActivityEvent[] = [
      { ts: "2026-01-15T10:00:00Z", tsEpoch: 100, type: "pipeline.started", agent: "builder1" },
      {
        ts: "2026-01-15T10:05:00Z",
        tsEpoch: 200,
        type: "commit",
        agent: "builder1",
        message: "feat",
      },
      {
        ts: "2026-01-15T10:10:00Z",
        tsEpoch: 300,
        type: "test.passed",
        agent: "tester1",
        count: "42",
      },
      { ts: "2026-01-15T10:15:00Z", tsEpoch: 400, type: "pipeline.completed", agent: "system" },
    ];
    const stats = computeActivityStats(events);
    expect(stats.totalEvents).toBe(4);
    expect(stats.commits).toBe(1);
    expect(stats.tests).toBe(1);
    expect(stats.pipelines).toBe(2);
    expect(stats.uniqueAgents).toBe(2);
    expect(latestEventPerAgent(events, false).map((e) => `${e.agent}:${e.type}`)).toEqual([
      "tester1:test.passed",
      "builder1:commit",
    ]);
  });
});
