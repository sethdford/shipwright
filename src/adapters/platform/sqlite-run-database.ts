import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, mkdtempSync, renameSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { DatabaseFacts, OpenWork, RunDatabase, Spared } from "../../contexts/platform";
import type { RunEvent } from "../../shared/kernel/run-history";
import { openDurabilityDb, SCHEMA_VERSION } from "../durability/sqlite/schema";

const TABLES = ["work_items", "journal_entries", "signals", "side_effects"] as const;
const WEEK_MS = 7 * 86_400_000;
/** The entries that only a resume of the same run reads. */
export const SPARE_ENTRIES = "type IN ('pipeline.facts', 'pipeline.cleanup')";
export const OPEN_WORK =
  'SELECT id, run_id AS "runId", pool, epoch, worker_id AS worker, expires_at AS "expiresAt", not_before AS "notBefore" FROM work_items WHERE outcome IS NULL ORDER BY seq';

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Says what is wrong with a database file, or nothing. */
function damageOf(db: Database): string | undefined {
  try {
    const [first] = db.query<{ integrity_check: string }, []>("PRAGMA integrity_check").all();
    if (first?.integrity_check !== "ok") return first?.integrity_check ?? "no answer";
    const names = db
      .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all();
    const missing = TABLES.filter((table) => !names.some(({ name }) => name === table));
    return missing.length > 0 ? `no table ${missing.join(", ")}` : undefined;
  } catch (error) {
    return messageOf(error);
  }
}

/** `~/.shipwright/durability.db`, the store of one machine. */
export class SqliteRunDatabase implements RunDatabase {
  constructor(
    private readonly path: string,
    private readonly history: () => Promise<readonly RunEvent[]>,
    readonly now: () => number = Date.now,
  ) {}

  events(): Promise<readonly RunEvent[]> {
    return this.history();
  }

  async facts(): Promise<DatabaseFacts> {
    const none = {
      backend: "sqlite" as const,
      place: this.path,
      schema: 0,
      schemaWanted: SCHEMA_VERSION,
      bytes: 0,
      entries: 0,
      weekBytes: 0,
      work: [],
      unconfirmed: [],
    };
    if (!existsSync(this.path)) return { ...none, exists: false };
    return this.reading((db) => {
      const damage = damageOf(db);
      return damage ? { ...none, exists: true, damage } : { ...none, ...this.countsOf(db) };
    });
  }

  private countsOf(db: Database) {
    const one = (sql: string, ...values: string[]): number =>
      db.query<{ n: number }, string[]>(sql).get(...values)?.n ?? 0;
    const since = new Date(this.now() - WEEK_MS).toISOString();
    return {
      exists: true,
      schema: one("SELECT user_version AS n FROM pragma_user_version"),
      bytes: statSync(this.path).size,
      entries: one("SELECT COUNT(*) AS n FROM journal_entries"),
      weekBytes: one(
        "SELECT COALESCE(SUM(LENGTH(data)), 0) AS n FROM journal_entries WHERE at >= ?",
        since,
      ),
      work: db.query<OpenWork, []>(OPEN_WORK).all(),
      unconfirmed: db
        .query<{ key: string }, []>("SELECT key FROM side_effects WHERE state = 'pending'")
        .all()
        .map(({ key }) => key),
    };
  }

  private reading<T>(read: (db: Database) => T): T {
    const db = new Database(this.path, { readonly: true });
    try {
      db.run("PRAGMA busy_timeout = 2000");
      return read(db);
    } finally {
      db.close();
    }
  }

  private writing<T>(write: (db: Database) => T): T {
    const db = openDurabilityDb(this.path);
    try {
      return write(db);
    } finally {
      db.close();
    }
  }

  async open(): Promise<void> {
    this.writing(() => undefined);
  }

  async export(target: string): Promise<void> {
    if (!existsSync(this.path)) throw new Error(`there is no run database at ${this.path}`);
    const file = resolve(target);
    if (existsSync(file)) throw new Error(`${file} is already there`);
    this.reading((db) => db.query("VACUUM INTO ?").run(file));
  }

  async import(source: string): Promise<{ kept?: string }> {
    if (!existsSync(source)) throw new Error(`there is no file ${source}`);
    const dir = mkdtempSync(join(tmpdir(), "shipwright-import-"));
    try {
      const copy = join(dir, "copy.db");
      copyFileSync(source, copy);
      checkCopy(copy, source);
      const kept = await this.setAside();
      this.writing((db) => replaceRows(db, copy, this.now()));
      return kept ? { kept } : {};
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /** Keeps what is there now: a copy of a sound database, or the damaged file itself. */
  private async setAside(): Promise<string | undefined> {
    const { exists, damage, work } = await this.facts();
    if (!exists) return undefined;
    const kept = `${this.path}.before-import-${this.now()}`;
    if (damage) {
      for (const end of ["", "-wal", "-shm"]) {
        if (existsSync(this.path + end)) renameSync(this.path + end, kept + end);
      }
      return kept;
    }
    refuseLive(work, this.now());
    await this.export(kept);
    return kept;
  }

  async spare(runIds: readonly string[], apply: boolean): Promise<Spared> {
    if (!existsSync(this.path)) return { entries: 0, signals: 0, bytes: 0 };
    const runs = JSON.stringify(runIds);
    const ended =
      "run_id IN (SELECT value FROM json_each(?)) AND run_id NOT IN (SELECT run_id FROM work_items WHERE outcome IS NULL)";
    const count = (db: Database, table: string, size: string, which: string) =>
      db
        .query<{ n: number; bytes: number }, [string]>(
          `SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(${size})), 0) AS bytes FROM ${table} WHERE ${which} AND ${ended}`,
        )
        .get(runs) ?? { n: 0, bytes: 0 };
    const spared = (db: Database): Spared => {
      const entries = count(db, "journal_entries", "data", SPARE_ENTRIES);
      const signals = count(db, "signals", "payload", "delivered = 1");
      return { entries: entries.n, signals: signals.n, bytes: entries.bytes + signals.bytes };
    };
    if (!apply) return this.reading(spared);
    return this.writing((db) => {
      const gone = db.transaction(() => {
        const before = spared(db);
        db.query(`DELETE FROM journal_entries WHERE ${SPARE_ENTRIES} AND ${ended}`).run(runs);
        db.query(`DELETE FROM signals WHERE delivered = 1 AND ${ended}`).run(runs);
        return before;
      });
      const before = gone.immediate();
      if (before.bytes > 0) db.run("VACUUM");
      return before;
    });
  }
}

export function refuseLive(work: readonly OpenWork[], now: number): void {
  const live = work.filter((item) => item.expiresAt > now);
  if (live.length > 0) {
    throw new Error(
      `${live.length} run(s) are working on it now (${live[0]?.runId}); stop them first`,
    );
  }
}

/** Refuses a file that is no sound run database, and brings an older one up to date. */
function checkCopy(copy: string, source: string): void {
  let damage: string | undefined;
  let db: Database | undefined;
  try {
    db = new Database(copy);
    damage = damageOf(db);
  } catch (error) {
    damage = messageOf(error);
  } finally {
    db?.close();
  }
  if (damage) throw new Error(`${source} is not a copy of a run database: ${damage}`);
  openDurabilityDb(copy).close();
}

/** All rows at once, so that a program that has the database open never sees half of them. */
function replaceRows(db: Database, copy: string, now: number): void {
  db.query("ATTACH DATABASE ? AS copy").run(copy);
  const replace = db.transaction(() => {
    refuseLive(db.query<OpenWork, []>(OPEN_WORK).all(), now);
    for (const table of TABLES) {
      db.run(`DELETE FROM main.${table}`);
      db.run(`INSERT INTO main.${table} SELECT * FROM copy.${table}`);
    }
  });
  replace.immediate();
  db.run("DETACH DATABASE copy");
}
