/** Read-only bun:sqlite adapter for dashboard/server.ts. */
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import type { DaemonEvent, ServerDbApi } from "../types/server.js";

function mapEventRow(r: Record<string, unknown>): DaemonEvent {
  const base: DaemonEvent = {
    ts: r.ts as string,
    ts_epoch: r.ts_epoch as number,
    type: r.type as string,
  };
  if (r.job_id) base.issue = parseInt(String(r.job_id).replace(/\D/g, "")) || undefined;
  if (r.stage) base.stage = r.stage as string;
  if (r.duration_secs) base.duration_s = r.duration_secs as number;
  if (r.status) base.result = r.status as string;
  if (r.metadata) {
    try {
      Object.assign(base, JSON.parse(r.metadata as string));
    } catch {
      /* ignore malformed metadata */
    }
  }
  return base;
}

function queryEventsAfter(conn: Database | null, afterId: number, limit: number): Array<Record<string, unknown>> {
  if (!conn) return [];
  try {
    return conn
      .query("SELECT * FROM events WHERE id > ? ORDER BY id ASC LIMIT ?")
      .all(afterId, limit) as Array<Record<string, unknown>>;
  } catch {
    return [];
  }
}

function queryEventsSince(conn: Database | null, since: number, limit: number): DaemonEvent[] {
  if (!conn) return [];
  try {
    const rows = conn
      .query(
        `SELECT ts, ts_epoch, type, job_id, stage, status, duration_secs, metadata
         FROM events WHERE ts_epoch >= ? ORDER BY ts_epoch DESC LIMIT ?`,
      )
      .all(since, limit) as Array<Record<string, unknown>>;
    return rows.reverse().map(mapEventRow);
  } catch {
    return [];
  }
}

function queryDaemonJobs(conn: Database | null, status?: string): Array<Record<string, unknown>> {
  if (!conn) return [];
  try {
    if (status) {
      return conn
        .query("SELECT * FROM daemon_state WHERE status = ? ORDER BY started_at DESC")
        .all(status) as Array<Record<string, unknown>>;
    }
    return conn
      .query("SELECT * FROM daemon_state ORDER BY started_at DESC LIMIT 50")
      .all() as Array<Record<string, unknown>>;
  } catch {
    return [];
  }
}

function queryCompletedDaemonJobs(conn: Database | null): Array<Record<string, unknown>> {
  if (!conn) return [];
  try {
    return conn
      .query(
        "SELECT * FROM daemon_state WHERE status IN ('completed', 'failed') ORDER BY completed_at DESC LIMIT 20",
      )
      .all() as Array<Record<string, unknown>>;
  } catch {
    return [];
  }
}

function queryTodayCosts(conn: Database | null): { total: number; count: number } {
  if (!conn) return { total: 0, count: 0 };
  try {
    const todayStart = new Date();
    todayStart.setUTCHours(0, 0, 0, 0);
    const epoch = Math.floor(todayStart.getTime() / 1000);
    const row = conn
      .query("SELECT COALESCE(SUM(cost_usd), 0) as total, COUNT(*) as count FROM cost_entries WHERE ts_epoch >= ?")
      .get(epoch) as { total: number; count: number } | null;
    return row || { total: 0, count: 0 };
  } catch {
    return { total: 0, count: 0 };
  }
}

function querySumCost(conn: Database | null): number {
  if (!conn) return 0;
  try {
    const row = conn
      .query("SELECT COALESCE(SUM(cost_usd), 0) as total FROM cost_entries")
      .get() as { total: number } | null;
    return row?.total ?? 0;
  } catch {
    return 0;
  }
}

function queryDbHeartbeats(conn: Database | null): Array<Record<string, unknown>> {
  if (!conn) return [];
  try {
    return conn.query("SELECT * FROM heartbeats ORDER BY updated_at DESC").all() as Array<Record<string, unknown>>;
  } catch {
    return [];
  }
}

function queryDbBudget(conn: Database | null): { dailyBudget: number } {
  if (!conn) return { dailyBudget: 0 };
  try {
    const row = conn
      .query("SELECT daily_budget_usd, enabled FROM budgets WHERE id = 1")
      .get() as { daily_budget_usd: number; enabled: number } | null;
    if (!row || row.enabled !== 1) return { dailyBudget: 0 };
    return { dailyBudget: row.daily_budget_usd || 0 };
  } catch {
    return { dailyBudget: 0 };
  }
}

export function createServerDb(dbFile: string): ServerDbApi {
  let db: Database | null = null;
  const getDb = (): Database | null => {
    if (db) return db;
    try {
      if (!existsSync(dbFile)) return null;
      db = new Database(dbFile, { readonly: true });
      db.exec("PRAGMA journal_mode=WAL;");
      return db;
    } catch {
      return null;
    }
  };
  return {
    getDb,
    queryEventsByIdGreaterThan: (afterId, limit = 100) => queryEventsAfter(getDb(), afterId, limit),
    queryEvents: (since = 0, limit = 200) => queryEventsSince(getDb(), since, limit),
    queryJobs: (status) => queryDaemonJobs(getDb(), status),
    queryCompletedJobs: () => queryCompletedDaemonJobs(getDb()),
    queryCostsToday: () => queryTodayCosts(getDb()),
    queryTotalCost: () => querySumCost(getDb()),
    queryHeartbeats: () => queryDbHeartbeats(getDb()),
    queryBudget: () => queryDbBudget(getDb()),
    close: () => {
      if (!db) return;
      try { db.close(); } catch { /* ignore */ }
      db = null;
    },
  };
}
