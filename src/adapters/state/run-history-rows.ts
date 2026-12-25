import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import type { JournalRow } from "../../shared/kernel/run-history";
import type { DurabilityConfig } from "../durability/open-durability";
import { BunPgClient } from "../durability/postgres";

/** The rows of the durability store that the run history is told from. */
export interface RunHistoryRows {
  exists(): boolean;
  /** All entries but the `state:` streams, oldest first. */
  journal(): Promise<readonly JournalRow[]>;
  /** The payloads of the daemon's issues that nobody holds a lease on, oldest first. */
  waitingIssues(now: number): Promise<readonly Record<string, unknown>[]>;
}

interface RawJournalRow {
  readonly [key: string]: unknown;
  readonly run_id: string;
  readonly type: string;
  readonly at: string;
  readonly data: unknown;
}

const WAITING =
  "(pool LIKE 'daemon:approved%' OR pool LIKE 'daemon:priority%' OR pool LIKE 'daemon:issues%') AND outcome IS NULL AND expires_at <=";
const JOURNAL =
  "SELECT run_id, type, at, data FROM journal_entries WHERE run_id NOT LIKE 'state:%'";

/** SQLite stores JSON as text; Postgres gives it back as an object. */
export function asObject(value: unknown): Record<string, unknown> | null {
  if (typeof value === "string") {
    try {
      return asObject(JSON.parse(value) ?? null);
    } catch {
      return null;
    }
  }
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function journalRows(rows: readonly RawJournalRow[]): readonly JournalRow[] {
  return rows.flatMap(({ data, run_id, type, at }) => {
    const parsed = asObject(data);
    return parsed ? [{ run_id, type, at, data: parsed }] : [];
  });
}

function payloads(rows: readonly { payload: unknown }[]): readonly Record<string, unknown>[] {
  return rows.map((row) => asObject(row.payload)).filter((payload) => payload !== null);
}

export class SqliteHistoryRows implements RunHistoryRows {
  constructor(private readonly path: string) {}

  exists(): boolean {
    return existsSync(this.path);
  }

  async journal(): Promise<readonly JournalRow[]> {
    return journalRows(this.query<RawJournalRow>(`${JOURNAL} ORDER BY at, run_id, seq`));
  }

  async waitingIssues(now: number): Promise<readonly Record<string, unknown>[]> {
    const sql = `SELECT payload FROM work_items WHERE ${WAITING} ? ORDER BY seq`;
    return payloads(this.query<{ payload: string }>(sql, now));
  }

  /** No database, or one that another version made, holds no history: the views then say so. */
  private query<Row>(sql: string, ...values: number[]): readonly Row[] {
    if (!this.exists()) return [];
    let db: Database | undefined;
    try {
      db = new Database(this.path, { readonly: true });
      // While a program sets the store up, it holds it for a moment: that is not an empty history.
      db.run("PRAGMA busy_timeout = 2000");
      return db.query<Row, number[]>(sql).all(...values);
    } catch {
      return [];
    } finally {
      db?.close();
    }
  }
}

/** The shared database of all machines. Not reaching it is an error, never an empty history. */
export class PostgresHistoryRows implements RunHistoryRows {
  constructor(private readonly url: string) {}

  exists(): boolean {
    return true;
  }

  async journal(): Promise<readonly JournalRow[]> {
    const order = 'ORDER BY at COLLATE "C", run_id COLLATE "C", seq';
    return journalRows(await this.query<RawJournalRow>("journal_entries", `${JOURNAL} ${order}`));
  }

  async waitingIssues(now: number): Promise<readonly Record<string, unknown>[]> {
    const sql = `SELECT payload FROM work_items WHERE ${WAITING} $1 ORDER BY seq`;
    return payloads(await this.query<{ payload: unknown }>("work_items", sql, now));
  }

  private async query<Row extends Record<string, unknown>>(
    table: string,
    sql: string,
    ...values: number[]
  ): Promise<readonly Row[]> {
    const client = new BunPgClient(this.url);
    try {
      const [found] = await client.query<{ name: string | null }>(
        "SELECT to_regclass($1)::text AS name",
        [table],
      );
      return found?.name ? await client.query<Row>(sql, values) : [];
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`the shared database is not available: ${message}`);
    } finally {
      await client.close();
    }
  }
}

export function historyRows(config: DurabilityConfig): RunHistoryRows {
  return config.backend === "postgres"
    ? new PostgresHistoryRows(config.url)
    : new SqliteHistoryRows(config.path);
}
