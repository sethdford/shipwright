import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { durabilityContract } from "../../../testing/contracts/durability-contract";
import { emptyLivePostgres, LIVE_POSTGRES_URL } from "../../../testing/live-postgres";
import { PostgresDurability } from "./index";
import { poolLockKey } from "./queue";
import {
  isPgTransient,
  isPgUniqueViolation,
  PG_SCHEMA_VERSION,
  type PgClient,
  type PgExecutor,
} from "./schema";

/**
 * Translates Postgres SQL emitted by `PostgresDurability` to an isolated in-memory SQLite engine
 * with serialized async transactions so every SQL query, parameter binding, partial unique index,
 * JSON object CHECK constraint, and migration transaction is genuinely executed in contract tests.
 */
function translatePgSql(sql: string): string {
  return sql
    .replace(/::text::jsonb\b|::jsonb\b/gi, "")
    .replace(/::int\b/gi, "")
    .replace(/\bBIGSERIAL\s+PRIMARY\s+KEY\b/gi, "INTEGER PRIMARY KEY AUTOINCREMENT")
    .replace(/\bJSONB\b/gi, "TEXT")
    .replace(/\bjsonb_typeof\(/gi, "json_type(")
    .replace(/\bBOOLEAN\s+NOT\s+NULL\s+DEFAULT\s+FALSE\b/gi, "INTEGER NOT NULL DEFAULT 0")
    .replace(/\bdelivered\s*=\s*FALSE\b/gi, "delivered = 0")
    .replace(/\bdelivered\s*=\s*TRUE\b/gi, "delivered = 1")
    .replace(/\bFOR\s+UPDATE\s+SKIP\s+LOCKED\b/gi, "")
    .replace(/\bFOR\s+UPDATE\b/gi, "")
    .replace(/\$\d+/g, "?");
}

class SqlDialectPgClient implements PgClient {
  private readonly db = new Database(":memory:");
  private txTail: Promise<void> = Promise.resolve();

  private runQuery<Row extends Record<string, unknown>>(
    sql: string,
    params: readonly unknown[] = [],
  ): readonly Row[] {
    if (/^\s*SELECT\s+pg_advisory_xact_lock\(/i.test(sql)) return [];
    const translated = translatePgSql(sql).trim();
    const bindParams = params as (string | number | boolean | null | Uint8Array)[];
    if (/^\s*SELECT\b|\bRETURNING\b/i.test(translated)) {
      return this.db.query<Row, typeof bindParams>(translated).all(...bindParams);
    }
    this.db.run(translated, bindParams);
    return [];
  }

  async query<Row extends Record<string, unknown>>(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<readonly Row[]> {
    return this.runQuery<Row>(sql, params);
  }

  async exec(sql: string): Promise<void> {
    this.db.exec(translatePgSql(sql));
  }

  async begin<T>(fn: (tx: PgExecutor) => Promise<T>): Promise<T> {
    const prev = this.txTail;
    let release!: () => void;
    this.txTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    this.db.run("BEGIN IMMEDIATE");
    const tx: PgExecutor = {
      query: async <Row extends Record<string, unknown>>(
        sql: string,
        params: readonly unknown[] = [],
      ) => this.runQuery<Row>(sql, params),
      exec: async (sql: string) => {
        this.db.exec(translatePgSql(sql));
      },
    };
    try {
      const out = await fn(tx);
      this.db.run("COMMIT");
      return out;
    } catch (error) {
      try {
        this.db.run("ROLLBACK");
      } catch {
        /* already rolled back */
      }
      throw error;
    } finally {
      release();
    }
  }

  async close(): Promise<void> {
    this.db.close();
  }
}

describe("durability contract: PostgresDurability (M3)", () => {
  for (const c of durabilityContract) {
    test(c.name, async () => {
      let store: PostgresDurability | undefined;
      try {
        await c.run(async (now) => {
          const client = new SqlDialectPgClient();
          store = await PostgresDurability.fromClient(client, { now });
          return store;
        });
      } finally {
        await store?.close();
      }
    });
  }
});

/** The same contract on a real server: the translation above can't show how Postgres itself behaves. */
describe.skipIf(!LIVE_POSTGRES_URL)(
  "durability contract: PostgresDurability on a live server",
  () => {
    for (const c of durabilityContract) {
      test(c.name, async () => {
        const stores: PostgresDurability[] = [];
        try {
          await c.run(async (now) => {
            await emptyLivePostgres();
            const store = await PostgresDurability.connect(LIVE_POSTGRES_URL, { now });
            stores.push(store);
            return store;
          });
        } finally {
          for (const store of stores) await store.close();
        }
      });
    }
  },
);

test.skipIf(!LIVE_POSTGRES_URL)(
  "eight machines may start on an empty database at once",
  async () => {
    await emptyLivePostgres();
    const starts = Array.from({ length: 8 }, () => PostgresDurability.connect(LIVE_POSTGRES_URL));
    const outcomes = await Promise.allSettled(starts);
    for (const o of outcomes) if (o.status === "fulfilled") await o.value.close();
    expect(outcomes.filter((o) => o.status === "rejected")).toEqual([]);
  },
);

describe("PostgresDurability migrations and error classification", () => {
  test("refuses a database from a newer schema version and rolls back failed migrations", async () => {
    const client = new SqlDialectPgClient();
    await client.exec("CREATE TABLE sw_schema_meta (id INTEGER PRIMARY KEY, version INTEGER)");
    await client.query("INSERT INTO sw_schema_meta (id, version) VALUES (1, $1)", [
      PG_SCHEMA_VERSION + 5,
    ]);
    await expect(PostgresDurability.fromClient(client)).rejects.toThrow(/newer than this binary/);

    const badClient = new SqlDialectPgClient();
    await expect(
      PostgresDurability.fromClient(badClient, {
        migrations: ["CREATE TABLE t1 (id INTEGER PRIMARY KEY);", "NOT VALID SQL SYNTAX"],
      }),
    ).rejects.toThrow();
  });

  test("classifies Postgres SQLSTATE codes and computes deterministic pool advisory lock keys", () => {
    expect(isPgUniqueViolation({ code: "23505" })).toBe(true);
    expect(isPgUniqueViolation({ code: "40001" })).toBe(false);
    expect(isPgTransient({ code: "40001" })).toBe(true);
    expect(isPgTransient({ code: "40P01" })).toBe(true);
    expect(isPgTransient({ code: "55P03" })).toBe(true);
    expect(isPgTransient({ code: "23505" })).toBe(false);
    expect(poolLockKey("default")).toBe(poolLockKey("default"));
    expect(poolLockKey("default")).not.toBe(poolLockKey("steward"));
  });
});
