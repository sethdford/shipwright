import { describe, expect, it } from "vitest";
import {
  describeDurabilityBackend,
  type PostgresQueryExecutor,
  readPostgresBreaker,
  readPostgresEvents,
  readPostgresWorkPoolSummary,
  sanitizePostgresUrl,
} from "./postgres-durability-reader.js";

describe("postgres-durability-reader (M3 dashboard parity)", () => {
  it("sanitizes credentials from Postgres URLs and detects active backend mode", () => {
    expect(sanitizePostgresUrl("postgresql://sw:supersecret@db.internal:5432/shipwright")).toBe(
      "postgresql://db.internal:5432/shipwright",
    );
    const pg = describeDurabilityBackend("/tmp/dur.db", {
      SHIPWRIGHT_DATABASE_URL: "postgres://user:pass@pg.local/sw",
    });
    expect(pg).toEqual({
      mode: "postgres",
      m3Enabled: true,
      sanitizedTarget: "postgres://pg.local/sw",
    });
    const sq = describeDurabilityBackend("/tmp/dur.db", {});
    expect(sq).toEqual({ mode: "sqlite", m3Enabled: false, sanitizedTarget: "/tmp/dur.db" });
  });

  it("reads chronological daemon events, work pool counts, and circuit breaker state from Postgres", async () => {
    const exec: PostgresQueryExecutor = {
      async query(sql) {
        if (sql.includes("FROM work_items")) {
          return [
            { state: "queued", count: "3" },
            { state: "running", count: 2 },
            { state: "succeeded", count: 14 },
          ] as never;
        }
        if (sql.includes("ORDER BY seq DESC LIMIT 1")) {
          return [{ data: JSON.stringify({ state: "open", failures: 5, window: 8, paused: false, reason: "test-trip" }) }] as never;
        }
        return [
          { type: "pipeline.completed", at: "2026-12-18T12:05:00.000Z", data: JSON.stringify({ issue: 42, result: "success" }) },
          { type: "pipeline.started", at: "2026-12-18T12:00:00.000Z", data: JSON.stringify({ issue: 42 }) },
        ] as never;
      },
    };
    const events = await readPostgresEvents(exec, 0, 50);
    expect(events.map((e) => e.type)).toEqual(["pipeline.started", "pipeline.completed"]);
    expect(await readPostgresWorkPoolSummary(exec)).toEqual({
      queued: 3,
      running: 2,
      succeeded: 14,
      failed: 0,
    });
    const breaker = await readPostgresBreaker(exec);
    expect(breaker).toEqual({ state: "open", failures: 5, window: 8, paused: false, reason: "test-trip" });
  });
});
