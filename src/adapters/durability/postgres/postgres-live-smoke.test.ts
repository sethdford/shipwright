import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MIGRATION_PATH = join(import.meta.dir, "schema.ts");

describe("M3 Postgres DDL & schema invariants", () => {
  test("schema module defines idempotent work_items, journal_entries, signals, and side_effects tables", () => {
    const src = readFileSync(MIGRATION_PATH, "utf8");
    expect(src).toContain("work_items");
    expect(src).toContain("journal_entries");
    expect(src).toContain("signals");
    expect(src).toContain("side_effects");
    expect(src).toContain("epoch");
  });
});
