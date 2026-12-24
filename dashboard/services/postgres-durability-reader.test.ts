import { describe, expect, it } from "vitest";
import { describeDurabilityBackend, sanitizePostgresUrl } from "./postgres-durability-reader.js";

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
    const sq = describeDurabilityBackend("/tmp/dur.db", { DATABASE_URL: "postgres://app.local/app" });
    expect(sq).toEqual({ mode: "sqlite", m3Enabled: false, sanitizedTarget: "/tmp/dur.db" });
  });
});
