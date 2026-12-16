import { describe, expect, test } from "bun:test";
import type { DoraStore } from "../ports";
import { runDora } from "./dora";

describe("runDora application use case", () => {
  test("renders show, dx, ai, trends, compare, and JSON export", async () => {
    const now = new Date("2026-12-16T12:00:00Z");
    const epoch = Math.floor(now.getTime() / 1000);
    const store: DoraStore = {
      hasEventsSource: async () => true,
      readEvents: async () => [
        {
          type: "pipeline.completed",
          tsEpoch: epoch - 600,
          result: "success",
          durationS: 1800,
          issueId: "42",
          costUsd: 2.0,
          selfHealCycles: 0,
        },
      ],
      now: () => now,
    };
    expect(await runDora(store, { subcommand: "show" })).toContain("Deploy Frequency");
    expect(await runDora(store, { subcommand: "dx" })).toContain("First-Time Pass Rate");
    expect(await runDora(store, { subcommand: "ai" })).toContain("Cache Hit Rate");
    expect(await runDora(store, { subcommand: "trends", days: 3 })).toContain(
      "Trends (Last 3 Days)",
    );
    expect(
      await runDora(store, { subcommand: "compare", currentDays: 7, previousDays: 7 }),
    ).toContain("Period Comparison Analysis");
    const exported = JSON.parse(await runDora(store, { subcommand: "export" }));
    expect(exported.timestamp).toBe("2026-12-16T12:00:00Z");
    expect(exported.current_period.total_runs).toBe(1);
    expect(exported.previous_period.total_runs).toBe(0);
  });

  test("warns gracefully when no events source exists", async () => {
    const store: DoraStore = {
      hasEventsSource: async () => false,
      readEvents: async () => [],
      now: () => new Date("2026-12-16T12:00:00Z"),
    };
    expect(await runDora(store, { subcommand: "dx" })).toContain("No events found");
    expect(await runDora(store, { subcommand: "ai" })).toContain("No events found");
    expect(await runDora(store, { subcommand: "trends", days: 3 })).toContain("No events found");
  });
});
