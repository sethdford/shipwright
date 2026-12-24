import { BunPgClient } from "../adapters/durability/postgres";

/** A throwaway Postgres for the tests that need a real one; empty where there is none. */
export const LIVE_POSTGRES_URL = process.env.SHIPWRIGHT_POSTGRES_TEST_URL ?? "";

/** Drops Shipwright's tables in the throwaway database. */
export async function emptyLivePostgres(): Promise<void> {
  const client = new BunPgClient(LIVE_POSTGRES_URL);
  await client.exec(
    "DROP TABLE IF EXISTS sw_schema_meta, work_items, journal_entries, signals, side_effects",
  );
  await client.close();
}
