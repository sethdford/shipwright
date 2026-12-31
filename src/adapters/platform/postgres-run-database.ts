import type { DatabaseFacts, OpenWork, RunDatabase, Spared } from "../../contexts/platform";
import type { RunEvent } from "../../shared/kernel/run-history";
import { BunPgClient, PG_SCHEMA_VERSION, PostgresDurability } from "../durability/postgres";
import { OPEN_WORK, SPARE_ENTRIES } from "./sqlite-run-database";

const WEEK_MS = 7 * 86_400_000;

/** The address as people may see it: no user, password or options. */
export function placeOf(url: string): string {
  const { host, pathname } = new URL(url);
  return `postgres://${host}${pathname}`;
}

const byHand = (what: string): never => {
  throw new Error(`a shared Postgres database is ${what} with its own tools (pg_dump, pg_restore)`);
};

/** The store that several machines share. */
export class PostgresRunDatabase implements RunDatabase {
  constructor(
    private readonly url: string,
    private readonly history: () => Promise<readonly RunEvent[]>,
    readonly now: () => number = Date.now,
  ) {}

  events(): Promise<readonly RunEvent[]> {
    return this.history();
  }

  private async using<T>(use: (client: BunPgClient) => Promise<T>): Promise<T> {
    const client = new BunPgClient(this.url);
    try {
      return await use(client);
    } finally {
      await client.close();
    }
  }

  async facts(): Promise<DatabaseFacts> {
    const none = {
      backend: "postgres" as const,
      place: placeOf(this.url),
      exists: true,
      schema: 0,
      schemaWanted: PG_SCHEMA_VERSION,
      bytes: 0,
      entries: 0,
      weekBytes: 0,
      work: [],
      unconfirmed: [],
    };
    try {
      return await this.using(async (client) => {
        const [found] = await client.query<{ name: string | null }>(
          "SELECT to_regclass('journal_entries')::text AS name",
        );
        return found?.name
          ? { ...none, ...(await this.countsOf(client)) }
          : { ...none, exists: false };
      });
    } catch (error) {
      return { ...none, damage: error instanceof Error ? error.message : String(error) };
    }
  }

  private async countsOf(client: BunPgClient) {
    const since = new Date(this.now() - WEEK_MS).toISOString();
    const [counts] = await client.query<{ entries: string; week: string; bytes: string }>(
      `SELECT COUNT(*) AS entries,
              COALESCE(SUM(LENGTH(data::text)) FILTER (WHERE at >= $1), 0) AS week,
              pg_total_relation_size('journal_entries') AS bytes
       FROM journal_entries`,
      [since],
    );
    const work = await client.query<Record<keyof OpenWork, unknown>>(OPEN_WORK);
    const pending = await client.query<{ key: string }>(
      "SELECT key FROM side_effects WHERE state = 'pending'",
    );
    const [meta] = await client.query<{ version: number }>(
      "SELECT version FROM sw_schema_meta WHERE id = 1",
    );
    return {
      schema: Number(meta?.version ?? 0),
      bytes: Number(counts?.bytes ?? 0),
      entries: Number(counts?.entries ?? 0),
      weekBytes: Number(counts?.week ?? 0),
      work: work.map(
        (row) =>
          ({
            ...row,
            expiresAt: Number(row.expiresAt),
            notBefore: Number(row.notBefore),
          }) as OpenWork,
      ),
      unconfirmed: pending.map(({ key }) => key),
    };
  }

  async open(): Promise<void> {
    const store = await PostgresDurability.connect(this.url);
    await store.close();
  }

  async export(): Promise<void> {
    byHand("copied");
  }

  async import(): Promise<{ kept?: string }> {
    return byHand("restored");
  }

  async spare(runIds: readonly string[], apply: boolean): Promise<Spared> {
    const ended =
      "run_id IN (SELECT jsonb_array_elements_text($1::text::jsonb)) AND run_id NOT IN (SELECT run_id FROM work_items WHERE outcome IS NULL)";
    const gone = (table: string, size: string, which: string) =>
      apply
        ? `WITH gone AS (DELETE FROM ${table} WHERE ${which} AND ${ended} RETURNING ${size}) SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(${size}::text)), 0) AS bytes FROM gone`
        : `SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(${size}::text)), 0) AS bytes FROM ${table} WHERE ${which} AND ${ended}`;
    return this.using((client) =>
      client.begin(async (tx) => {
        const runs = [JSON.stringify(runIds)];
        type Row = { n: string; bytes: string };
        const [entries] = await tx.query<Row>(gone("journal_entries", "data", SPARE_ENTRIES), runs);
        const [signals] = await tx.query<Row>(gone("signals", "payload", "delivered"), runs);
        return {
          entries: Number(entries?.n ?? 0),
          signals: Number(signals?.n ?? 0),
          bytes: Number(entries?.bytes ?? 0) + Number(signals?.bytes ?? 0),
        };
      }),
    );
  }
}
