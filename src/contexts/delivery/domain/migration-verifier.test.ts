import { describe, expect, test } from "bun:test";
import { auditMigrationPlan, parseZ3MigrationVerdict } from "./migration-verifier";

describe("migration-verifier (v16.0 Pack 5 — Zero-Downtime DB Migrations)", () => {
  test("approves reversible expand DDL with CONCURRENTLY index and default value", () => {
    const res = auditMigrationPlan({
      id: "20261222_add_loyalty_tier",
      phase: "expand",
      upSql: [
        "ALTER TABLE orders ADD COLUMN loyalty_tier TEXT NOT NULL DEFAULT 'standard';",
        "CREATE INDEX CONCURRENTLY idx_orders_loyalty ON orders(loyalty_tier);",
      ].join("\n"),
      downSql: [
        "DROP INDEX CONCURRENTLY IF EXISTS idx_orders_loyalty;",
        "ALTER TABLE orders DROP COLUMN IF EXISTS loyalty_tier;",
      ].join("\n"),
      dualVersionCompatible: true,
    });
    expect(res.safe).toBe(true);
    expect(res.exclusiveLockHazards).toBe(0);
    expect(res.backwardBreakingHazards).toBe(0);
    expect(res.reversible).toBe(true);
    expect(res.smt2).toContain("(set-logic QF_LIA)");
  });

  test("blocks NOT NULL without DEFAULT, non-concurrent index, DROP during expand, and missing rollback", () => {
    const res = auditMigrationPlan({
      id: "20261222_unsafe_rewrite",
      phase: "expand",
      upSql: [
        "ALTER TABLE orders ADD COLUMN tax_code TEXT NOT NULL;",
        "CREATE INDEX idx_orders_tax ON orders(tax_code);",
        "ALTER TABLE orders DROP COLUMN legacy_ref;",
      ].join("\n"),
      downSql: "",
      dualVersionCompatible: false,
    });
    expect(res.safe).toBe(false);
    expect(res.exclusiveLockHazards).toBe(2);
    expect(res.backwardBreakingHazards).toBe(3);
    expect(res.reversible).toBe(false);
    expect(parseZ3MigrationVerdict(0, "unsat\n", "").proved).toBe(true);
    expect(parseZ3MigrationVerdict(0, "sat\n", "").verdict).toBe("COUNTEREXAMPLE_SAT");
  });
});
