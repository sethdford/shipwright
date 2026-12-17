import { describe, expect, test } from "bun:test";
import type { ActivityStore } from "../ports";
import { runActivity } from "./activity";

describe("runActivity application use case", () => {
  test("fails cleanly with 'No events yet' when store has no events source", async () => {
    const store: ActivityStore = {
      hasEventsSource: async () => false,
      readEvents: async () => [],
      watchEvents: async () => {},
      now: () => new Date("2026-12-16T12:00:00Z"),
    };
    for (const sub of ["snapshot", "stats", "agents"] as const) {
      const res = await runActivity(store, { subcommand: sub, filter: {} }, () => {});
      expect(res.ok).toBe(false);
    }
  });

  test("renders snapshot, history, stats, and agents from store events", async () => {
    const store: ActivityStore = {
      hasEventsSource: async () => true,
      readEvents: async () => [
        {
          ts: "2026-01-15T10:00:00Z",
          tsEpoch: 1_768_480_800,
          type: "commit",
          agent: "builder1",
          message: "Add feature",
        },
        {
          ts: "2026-01-15T10:10:00Z",
          tsEpoch: 1_768_481_400,
          type: "test.passed",
          agent: "tester1",
          count: "42",
        },
      ],
      watchEvents: async (onEvent) => {
        onEvent({
          ts: "2026-01-15T10:20:00Z",
          tsEpoch: 1_768_482_000,
          type: "commit",
          agent: "builder1",
          message: "Live commit",
        });
      },
      now: () => new Date("2026-01-15T10:30:00Z"),
    };
    const stats = await runActivity(store, { subcommand: "stats", filter: {} }, () => {});
    expect(stats.ok && stats.output).toContain("Total Events: 2");
    expect(stats.ok && stats.output).toContain("Commits: 1");

    const hist = await runActivity(
      store,
      { subcommand: "history", range: "all", filter: {} },
      () => {},
    );
    expect(hist.ok && hist.output).toContain("📦");
    expect(hist.ok && hist.output).toContain("2026-01-15 10:00:00");

    const agents = await runActivity(store, { subcommand: "agents", filter: {} }, () => {});
    expect(agents.ok && agents.output).toContain("builder1");
    expect(agents.ok && agents.output).toContain("tester1");

    const watched: string[] = [];
    const watch = await runActivity(store, { subcommand: "watch", filter: {} }, (l) =>
      watched.push(l),
    );
    expect(watch.ok).toBe(true);
    expect(watched.join("\n")).toContain("Live commit");
  });
});
