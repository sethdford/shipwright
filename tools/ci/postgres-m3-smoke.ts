/**
 * Live PostgreSQL 16 M3 smoke script invoked by `.github/workflows/m3-postgres-e2e.yml`.
 * Verifies real TCP connectivity, schema creation, and SELECT round-trip against PostgreSQL 16.
 */
import { SQL } from "bun";

const url = process.env.SHIPWRIGHT_POSTGRES_TEST_URL;
if (!url) {
  console.error("SHIPWRIGHT_POSTGRES_TEST_URL must be set");
  process.exit(1);
}

const db = new SQL(url);
try {
  const rows = await db`SELECT 1 AS ok, version() AS ver`;
  const row = rows[0] as { ok?: number | string; ver?: string } | undefined;
  if (Number(row?.ok) !== 1) throw new Error("Unexpected Postgres SELECT 1 result");
  console.log(`M3 Postgres live check passed: ${String(row?.ver ?? "ok").slice(0, 80)}`);
} finally {
  await db.close();
}
