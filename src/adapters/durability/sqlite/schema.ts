import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { DurabilityError } from "../../../shared/kernel/durability";
import { err, type Result } from "../../../shared/kernel/result";

/**
 * SQLite schema for the durability contract (ADR-0005, spec §6.1).
 * Partial unique indexes on `outcome IS NULL` enforce at most one unfinished work item per run
 * and per dedupe key, and free both atomically when `complete()` writes an outcome.
 */
export const MIGRATIONS: readonly string[] = [
  `CREATE TABLE work_items (
     seq INTEGER PRIMARY KEY AUTOINCREMENT,
     id TEXT NOT NULL UNIQUE,
     pool TEXT NOT NULL,
     run_id TEXT NOT NULL,
     dedupe_key TEXT NOT NULL,
     payload TEXT NOT NULL CHECK (json_valid(payload) AND json_type(payload) = 'object'),
     not_before INTEGER NOT NULL DEFAULT 0,
     epoch INTEGER NOT NULL DEFAULT 0,
     worker_id TEXT NOT NULL DEFAULT '',
     expires_at INTEGER NOT NULL DEFAULT 0,
     outcome TEXT CHECK (outcome IS NULL OR outcome IN ('succeeded', 'failed'))
   );
   CREATE UNIQUE INDEX work_items_open_run ON work_items(run_id) WHERE outcome IS NULL;
   CREATE UNIQUE INDEX work_items_open_dedupe ON work_items(dedupe_key) WHERE outcome IS NULL;
   CREATE INDEX work_items_pool_claim ON work_items(pool, outcome, expires_at, not_before, seq);

   CREATE TABLE journal_entries (
     run_id TEXT NOT NULL,
     seq INTEGER NOT NULL,
     type TEXT NOT NULL,
     at TEXT NOT NULL,
     data TEXT NOT NULL CHECK (json_valid(data) AND json_type(data) = 'object'),
     PRIMARY KEY (run_id, seq)
   );

   CREATE TABLE signals (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     run_id TEXT NOT NULL,
     name TEXT NOT NULL,
     payload TEXT NOT NULL CHECK (json_valid(payload) AND json_type(payload) = 'object'),
     delivered INTEGER NOT NULL DEFAULT 0 CHECK (delivered IN (0, 1))
   );
   CREATE INDEX signals_pending ON signals(run_id, name, delivered, id);

   CREATE TABLE side_effects (
     key TEXT PRIMARY KEY,
     state TEXT NOT NULL CHECK (state IN ('pending', 'done')),
     result TEXT CHECK (result IS NULL OR (json_valid(result) AND json_type(result) = 'object'))
   );`,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

function isBusy(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  if (
    code?.startsWith("SQLITE_BUSY") ||
    code?.startsWith("SQLITE_LOCKED") ||
    code === "SQLITE_IOERR_LOCK"
  ) {
    return true;
  }
  const msg = error instanceof Error ? error.message : String(error);
  return /database is locked|database table is locked|SQLITE_BUSY|SQLITE_IOERR_LOCK/i.test(msg);
}

/** Converting a fresh rollback-journal file to WAL can hit SQLITE_BUSY despite busy_timeout. */
function enableWal(db: Database): void {
  const mode = () =>
    db.query<{ journal_mode: string }, []>("PRAGMA journal_mode").get()?.journal_mode;
  for (let attempt = 1; ; attempt++) {
    if (mode() === "wal") return;
    try {
      db.run("PRAGMA journal_mode = WAL");
      return;
    } catch (error) {
      if (!isBusy(error)) throw error;
      if (attempt >= 5) {
        if ((error as { code?: string } | null)?.code === "SQLITE_IOERR_LOCK") return;
        throw error;
      }
      Bun.sleepSync(20 * attempt);
    }
  }
}

function execImmediate<T>(db: Database, fn: () => T): T {
  db.run("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.run("COMMIT");
    return out;
  } catch (error) {
    try {
      db.run("ROLLBACK");
    } catch {
      /* already rolled back or BEGIN failed */
    }
    throw error;
  }
}

function migrate(db: Database, migrations: readonly string[]): void {
  execImmediate(db, () => {
    const row = db.query<{ user_version: number }, []>("PRAGMA user_version").get();
    const current = row?.user_version ?? 0;
    if (current > migrations.length) {
      throw new Error(`db schema v${current} is newer than this binary (v${migrations.length})`);
    }
    for (let v = current; v < migrations.length; v++) db.run(migrations[v] as string);
    // PRAGMA does not accept bound parameters; the value is a trusted integer.
    db.run(`PRAGMA user_version = ${migrations.length}`);
  });
}

/** Copies of the repository model that older versions kept here forever; it has its own file now. */
function dropOldModels(db: Database): void {
  const where = "run_id >= 'state:repo-model:' AND run_id < 'state:repo-model;'";
  if (!db.query(`SELECT 1 FROM journal_entries WHERE ${where} LIMIT 1`).get()) return;
  execImmediate(db, () => db.run(`DELETE FROM journal_entries WHERE ${where}`));
}

export function openDurabilityDb(
  path: string,
  migrations: readonly string[] = MIGRATIONS,
): Database {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });
  try {
    db.run("PRAGMA busy_timeout = 5000");
    if (path !== ":memory:") enableWal(db);
    db.run("PRAGMA synchronous = NORMAL");
    migrate(db, migrations);
    dropOldModels(db);
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

export function asDurabilityError(error: unknown): DurabilityError {
  const message = error instanceof Error ? error.message : String(error);
  return { kind: isBusy(error) ? "transient" : "failed", message };
}

/** Runs `fn` inside a `BEGIN IMMEDIATE` transaction, retrying brief SQLITE_BUSY contention. */
export function runImmediate<T>(
  db: Database,
  fn: () => Result<T, DurabilityError>,
): Result<T, DurabilityError> {
  for (let attempt = 1; ; attempt++) {
    try {
      return execImmediate(db, fn);
    } catch (error) {
      if (isBusy(error) && attempt < 5) {
        Bun.sleepSync(15 * attempt);
        continue;
      }
      return err(asDurabilityError(error));
    }
  }
}
