import { SQL } from "bun";
import type { DurabilityError } from "../../../shared/kernel/durability";
import { err, type Result } from "../../../shared/kernel/result";

/**
 * PostgreSQL schema for the M3 multi-machine durability contract (ADR-0005, spec §6.1).
 * Partial unique indexes on `outcome IS NULL` enforce at most one unfinished work item per run
 * and per dedupe key, and free both atomically when `complete()` records an outcome.
 */
export const PG_MIGRATIONS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS work_items (
     seq BIGSERIAL PRIMARY KEY,
     id TEXT NOT NULL UNIQUE,
     pool TEXT NOT NULL,
     run_id TEXT NOT NULL,
     dedupe_key TEXT NOT NULL,
     payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
     not_before BIGINT NOT NULL DEFAULT 0,
     epoch INTEGER NOT NULL DEFAULT 0,
     worker_id TEXT NOT NULL DEFAULT '',
     expires_at BIGINT NOT NULL DEFAULT 0,
     outcome TEXT CHECK (outcome IS NULL OR outcome IN ('succeeded', 'failed'))
   );
   CREATE UNIQUE INDEX IF NOT EXISTS work_items_open_run ON work_items(run_id) WHERE outcome IS NULL;
   CREATE UNIQUE INDEX IF NOT EXISTS work_items_open_dedupe ON work_items(dedupe_key) WHERE outcome IS NULL;
   CREATE INDEX IF NOT EXISTS work_items_pool_claim ON work_items(pool, outcome, expires_at, not_before, seq);

   CREATE TABLE IF NOT EXISTS journal_entries (
     run_id TEXT NOT NULL,
     seq INTEGER NOT NULL,
     type TEXT NOT NULL,
     at TEXT NOT NULL,
     data JSONB NOT NULL CHECK (jsonb_typeof(data) = 'object'),
     PRIMARY KEY (run_id, seq)
   );

   CREATE TABLE IF NOT EXISTS signals (
     id BIGSERIAL PRIMARY KEY,
     run_id TEXT NOT NULL,
     name TEXT NOT NULL,
     payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
     delivered BOOLEAN NOT NULL DEFAULT FALSE
   );
   CREATE INDEX IF NOT EXISTS signals_pending ON signals(run_id, name, delivered, id);

   CREATE TABLE IF NOT EXISTS side_effects (
     key TEXT PRIMARY KEY,
     state TEXT NOT NULL CHECK (state IN ('pending', 'done')),
     result JSONB CHECK (result IS NULL OR jsonb_typeof(result) = 'object')
   );`,
];

/** Any number that no pool's lock key is likely to be: it only has to be the same everywhere. */
const MIGRATION_LOCK = 9_287_005;

export const PG_SCHEMA_VERSION = PG_MIGRATIONS.length;

/** Minimal parameterized query executor for one Postgres transaction or connection. */
export interface PgExecutor {
  query<Row extends Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<readonly Row[]>;
  exec(sql: string): Promise<void>;
}

/** Transaction-capable Postgres client abstraction (backed by `Bun.SQL` in production). */
export interface PgClient extends PgExecutor {
  begin<T>(fn: (tx: PgExecutor) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Production `PgClient` backed by Bun's built-in `SQL` PostgreSQL driver. */
export class BunPgClient implements PgClient {
  private readonly sql: SQL;

  constructor(url: string) {
    this.sql = new SQL(url);
  }

  async query<Row extends Record<string, unknown>>(
    text: string,
    params: readonly unknown[] = [],
  ): Promise<readonly Row[]> {
    const rows = await this.sql.unsafe(text, [...params]);
    return Array.isArray(rows) ? (rows as Row[]) : [];
  }

  async exec(text: string): Promise<void> {
    await this.sql.unsafe(text);
  }

  async begin<T>(fn: (tx: PgExecutor) => Promise<T>): Promise<T> {
    return this.sql.begin(async (txSql) => {
      const tx: PgExecutor = {
        query: async <Row extends Record<string, unknown>>(
          text: string,
          params: readonly unknown[] = [],
        ) => {
          const rows = await txSql.unsafe(text, [...params]);
          return Array.isArray(rows) ? (rows as Row[]) : [];
        },
        exec: async (text: string) => {
          await txSql.unsafe(text);
        },
      };
      return fn(tx);
    });
  }

  async close(): Promise<void> {
    await this.sql.close();
  }
}

export function isPgUniqueViolation(error: unknown): boolean {
  const code = (error as { code?: string; errno?: string } | null)?.code;
  if (code === "23505") return true;
  const msg = error instanceof Error ? error.message : String(error);
  return /duplicate key value violates unique constraint|UNIQUE constraint failed/i.test(msg);
}

export function isPgTransient(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code ?? "";
  if (code === "40001" || code === "40P01" || code === "55P03" || code === "57P01") return true;
  const msg = error instanceof Error ? error.message : String(error);
  return /could not serialize|deadlock detected|lock not available|connection reset/i.test(msg);
}

export function asPgDurabilityError(error: unknown): DurabilityError {
  const message = error instanceof Error ? error.message : String(error);
  return { kind: isPgTransient(error) ? "transient" : "failed", message };
}

/** Runs `fn` inside a Postgres transaction with retry on transient serialization/deadlock faults. */
export async function runPgTx<T>(
  client: PgClient,
  fn: (tx: PgExecutor) => Promise<Result<T, DurabilityError>>,
): Promise<Result<T, DurabilityError>> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await client.begin(fn);
    } catch (error) {
      // Somebody else wrote the same row first: the next try reads it.
      const again = isPgTransient(error) || isPgUniqueViolation(error);
      if (again && attempt < 5) {
        await Bun.sleep(15 * attempt);
        continue;
      }
      return err(asPgDurabilityError(error));
    }
  }
}

/** Applies pending schema migrations atomically under a schema-version row lock. */
export async function migratePostgres(
  client: PgClient,
  migrations: readonly string[] = PG_MIGRATIONS,
): Promise<void> {
  await client.begin(async (tx) => {
    // Two machines may start on an empty database at once, and `IF NOT EXISTS` does not make one wait.
    await tx.query("SELECT pg_advisory_xact_lock($1)", [MIGRATION_LOCK]);
    await tx.exec(
      `CREATE TABLE IF NOT EXISTS sw_schema_meta (
         id INTEGER PRIMARY KEY CHECK (id = 1),
         version INTEGER NOT NULL
       );`,
    );
    const rows = await tx.query<{ version: number }>(
      "SELECT version FROM sw_schema_meta WHERE id = 1 FOR UPDATE",
    );
    const current = Number(rows[0]?.version ?? 0);
    if (current > migrations.length) {
      throw new Error(`db schema v${current} is newer than this binary (v${migrations.length})`);
    }
    for (let v = current; v < migrations.length; v++) {
      await tx.exec(migrations[v] as string);
    }
    await tx.query(
      `INSERT INTO sw_schema_meta (id, version) VALUES (1, $1)
       ON CONFLICT (id) DO UPDATE SET version = EXCLUDED.version`,
      [migrations.length],
    );
  });
}

/** A JSON column: some drivers give its text, others the object. */
export const jsonColumn = (
  value: string | Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> =>
  typeof value === "string" ? (JSON.parse(value) as Record<string, unknown>) : value;
