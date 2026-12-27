/**
 * Port of `scripts/sw-db.sh` (F2 — uses WorkspaceStore port only).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import type { PlatformIO } from "./platform-io";

const HELP_TEXT = [
  "shipwright db — SQLite Persistence Layer",
  "",
  "USAGE",
  "  shipwright db <command> [options]",
  "",
  "COMMANDS",
  "  init                Initialize database schema (creates DB, enables WAL)",
  "  migrate             Apply schema migrations",
  "  status              Show database stats, sync status, recent runs",
  "  query [status]      Query pipeline runs by status",
  "  export [file]       Export a full copy of the database",
  "  import <file>       Restore a copy made by export",
  "  cleanup [days]      Delete events and costs older than N days (default 30)",
  "  health              Run database health checks",
  "  help                Show this help",
].join("\n");

const SCHEMA_SQL = [
  "PRAGMA journal_mode=WAL;",
  "CREATE TABLE IF NOT EXISTS _schema (version INTEGER PRIMARY KEY, created_at TEXT, applied_at TEXT);",
  "CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT, job_id TEXT, payload TEXT, ts INTEGER);",
  "CREATE TABLE IF NOT EXISTS jobs (job_id TEXT PRIMARY KEY, issue INTEGER, status TEXT, stage TEXT, updated_at TEXT);",
  "CREATE TABLE IF NOT EXISTS costs (id INTEGER PRIMARY KEY AUTOINCREMENT, issue INTEGER, cost_usd REAL, ts INTEGER);",
  "CREATE TABLE IF NOT EXISTS heartbeats (job_id TEXT PRIMARY KEY, issue INTEGER, stage TEXT, updated_at TEXT);",
  "INSERT OR REPLACE INTO _schema (version, created_at, applied_at) VALUES (1, datetime('now'), datetime('now'));",
].join(" ");

function dbPath(ws: WorkspaceStore): string {
  return ws.env.DB_FILE || `${ws.home}/.shipwright/shipwright.db`;
}

interface SqlResult {
  readonly ok: boolean;
  readonly out: string;
  readonly err: string;
}

async function execSql(ws: WorkspaceStore, sql: string): Promise<SqlResult> {
  const file = dbPath(ws);
  await ws.run(["mkdir", "-p", file.slice(0, file.lastIndexOf("/"))], { timeoutMs: 2_000 });
  const r = await ws.run(["sqlite3", file, sql], { timeoutMs: 5_000 });
  return { ok: r.exitCode === 0, out: r.stdout.trim(), err: r.stderr.trim() };
}

async function handleExport(ws: WorkspaceStore, target: string, io: PlatformIO): Promise<number> {
  if (!(await ws.exists(dbPath(ws)))) {
    io.err(`No database to export at ${dbPath(ws)}`);
    return 1;
  }
  const quoted = target.replaceAll("'", "''");
  const res = await execSql(ws, `VACUUM INTO '${quoted}';`);
  if (!res.ok) {
    io.err(`Export failed: ${res.err}`);
    return 1;
  }
  io.out(`Exported database backup to ${target}`);
  return 0;
}

/** Restores a file written by `db export`; the current database is kept beside it. */
async function handleImport(
  file: string | undefined,
  ws: WorkspaceStore,
  io: PlatformIO,
): Promise<number> {
  if (!file) {
    io.err("Please provide a file to import");
    return 1;
  }
  const check = await ws.run(["sqlite3", "-readonly", file, "PRAGMA integrity_check;"]);
  const tables = await ws.run(["sqlite3", "-readonly", file, "SELECT COUNT(*) FROM events;"]);
  if (check.exitCode !== 0 || check.stdout.trim() !== "ok" || tables.exitCode !== 0) {
    io.err(`Not a Shipwright database backup: ${file}`);
    return 1;
  }
  if (await ws.exists(dbPath(ws))) {
    const kept = `${dbPath(ws)}.before-import-${Date.now()}`;
    if ((await handleExport(ws, kept, io)) !== 0) return 1;
  }
  const restored = await execSql(ws, `.restore ${JSON.stringify(file)}`);
  if (!restored.ok) {
    io.err(`Import failed: ${restored.err}`);
    return 1;
  }
  io.out(`Imported database backup from ${file}`);
  return 0;
}

async function handleCleanup(raw: string, ws: WorkspaceStore, io: PlatformIO): Promise<number> {
  const days = Number(raw);
  if (!Number.isInteger(days) || days <= 0) {
    io.err("Usage: shipwright db cleanup [days]");
    return 1;
  }
  const cutoff = Math.floor(Date.now() / 1000) - days * 86_400;
  const res = await execSql(
    ws,
    `DELETE FROM events WHERE ts < ${cutoff}; SELECT changes(); DELETE FROM costs WHERE ts < ${cutoff}; SELECT changes();`,
  );
  if (!res.ok) {
    io.err(`Cleanup failed: ${res.err}`);
    return 1;
  }
  const [events = "0", costs = "0"] = res.out.split("\n");
  io.out(`Deleted ${events} event(s) and ${costs} cost record(s) older than ${days} days.`);
  return 0;
}

async function handleDbMutation(
  sub: string,
  args: readonly string[],
  ws: WorkspaceStore,
  io: PlatformIO,
): Promise<number | null> {
  if (sub === "init" || sub === "migrate") {
    const r = await execSql(ws, SCHEMA_SQL);
    if (!r.ok) {
      io.err("sqlite3 unavailable or schema init failed");
      return 1;
    }
    io.out(`Database initialized at ${dbPath(ws)} (WAL mode, schema v1)`);
    return 0;
  }
  if (sub === "export")
    return handleExport(ws, args[1] || `${ws.home}/.shipwright/shipwright-backup.db`, io);
  if (sub === "import") return handleImport(args[1], ws, io);
  if (sub === "cleanup") return handleCleanup(args[1] ?? "30", ws, io);
  return null;
}

async function handleHealth(ws: WorkspaceStore, io: PlatformIO): Promise<number> {
  if (!(await ws.exists(dbPath(ws)))) {
    io.out(`Database not initialized (${dbPath(ws)})`);
    return 0;
  }
  const check = await execSql(ws, "PRAGMA integrity_check;");
  if (!check.ok || check.out !== "ok") {
    io.err(`Database damaged: ${dbPath(ws)}: ${check.err || check.out}`);
    return 1;
  }
  io.out(`Database healthy: ${dbPath(ws)}`);
  return 0;
}

export async function runDb(
  args: readonly string[],
  ws: WorkspaceStore,
  io: PlatformIO,
): Promise<number> {
  const sub = args[0] ?? "help";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (sub === "status" || sub === "health") return handleHealth(ws, io);
  if (sub === "query") {
    const status = args[1] ?? "";
    const sql = status
      ? `SELECT job_id, issue, status FROM jobs WHERE status='${status.replace(/[^a-zA-Z0-9_-]/g, "")}';`
      : "SELECT job_id, issue, status FROM jobs;";
    const r = await execSql(ws, sql);
    if (!r.ok) io.err(`Query failed: ${r.err}`);
    else io.out(r.out || "No matching runs.");
    return r.ok ? 0 : 1;
  }
  const mut = await handleDbMutation(sub, args, ws, io);
  if (mut !== null) return mut;
  io.err(`Unknown command: ${sub}`);
  return 1;
}
