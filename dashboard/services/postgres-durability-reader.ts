import type { DaemonEvent } from "../types/index.js";
import type { BreakerSnapshot } from "./durability-reader.js";

export interface PostgresRow {
  readonly [column: string]: unknown;
}

export interface PostgresQueryExecutor {
  query<T extends PostgresRow = PostgresRow>(sql: string, params?: readonly unknown[]): Promise<readonly T[]>;
}

export interface DurabilityBackendInfo {
  readonly mode: "postgres" | "sqlite";
  readonly m3Enabled: boolean;
  readonly sanitizedTarget: string;
}

export function resolvePostgresUrl(env: Record<string, string | undefined> = process.env): string | null {
  const raw = env.SHIPWRIGHT_DATABASE_URL || env.DATABASE_URL || "";
  const trimmed = raw.trim();
  return /^postgres(ql)?:\/\//i.test(trimmed) ? trimmed : null;
}

export function sanitizePostgresUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.hostname}${parsed.port ? `:${parsed.port}` : ""}${parsed.pathname}`;
  } catch {
    return "postgres://<configured>";
  }
}

export function describeDurabilityBackend(
  sqlitePath: string,
  env: Record<string, string | undefined> = process.env,
): DurabilityBackendInfo {
  const pgUrl = resolvePostgresUrl(env);
  if (pgUrl) {
    return { mode: "postgres", m3Enabled: true, sanitizedTarget: sanitizePostgresUrl(pgUrl) };
  }
  return { mode: "sqlite", m3Enabled: false, sanitizedTarget: sqlitePath };
}

function toDaemonEvent(row: PostgresRow): DaemonEvent {
  let payload: Record<string, unknown> = {};
  if (typeof row.data === "string") {
    try {
      payload = JSON.parse(row.data) as Record<string, unknown>;
    } catch {
      payload = {};
    }
  } else if (row.data && typeof row.data === "object") {
    payload = row.data as Record<string, unknown>;
  }
  const at = typeof row.at === "string" ? row.at : new Date().toISOString();
  const parsedMs = Date.parse(at);
  const tsEpoch =
    typeof payload.ts_epoch === "number"
      ? payload.ts_epoch
      : Number.isFinite(parsedMs)
        ? Math.floor(parsedMs / 1000)
        : Math.floor(Date.now() / 1000);
  return {
    ...payload,
    ts: at,
    ts_epoch: tsEpoch,
    type: String(row.type ?? "event"),
  };
}

/** Reads `daemon:events` journal entries from M3 shared Postgres in chronological order. */
export async function readPostgresEvents(
  exec: PostgresQueryExecutor,
  sinceEpoch = 0,
  limit = 1000,
): Promise<DaemonEvent[]> {
  const capped = Math.max(1, Math.min(5000, Math.floor(limit)));
  const rows = await exec.query(
    `SELECT type, at, data FROM journal_entries
     WHERE run_id = $1
     ORDER BY seq DESC LIMIT $2`,
    ["daemon:events", capped],
  );
  return [...rows]
    .reverse()
    .map(toDaemonEvent)
    .filter((e) => (e.ts_epoch ?? 0) >= sinceEpoch);
}

/** Reads active/queued work item counts per pool from M3 Postgres `work_items`. */
export async function readPostgresWorkPoolSummary(
  exec: PostgresQueryExecutor,
  nowMs = Date.now(),
): Promise<{ queued: number; running: number; succeeded: number; failed: number }> {
  const rows = await exec.query<{ state: string; count: string | number }>(
    `SELECT
       CASE
         WHEN outcome = 'succeeded' THEN 'succeeded'
         WHEN outcome = 'failed' THEN 'failed'
         WHEN expires_at > $1 THEN 'running'
         ELSE 'queued'
       END AS state,
       COUNT(*) AS count
     FROM work_items
     GROUP BY 1`,
    [nowMs],
  );
  const counts = { queued: 0, running: 0, succeeded: 0, failed: 0 };
  for (const r of rows) {
    const n = Number(r.count) || 0;
    if (r.state === "queued") counts.queued = n;
    else if (r.state === "running") counts.running = n;
    else if (r.state === "succeeded") counts.succeeded = n;
    else if (r.state === "failed") counts.failed = n;
  }
  return counts;
}

/** Reads circuit-breaker state from M3 Postgres `journal_entries` (`breaker:state`). */
export async function readPostgresBreaker(exec: PostgresQueryExecutor): Promise<BreakerSnapshot> {
  const rows = await exec.query<{ data: unknown }>(
    `SELECT data FROM journal_entries WHERE run_id = $1 ORDER BY seq DESC LIMIT 1`,
    ["breaker:state"],
  );
  const raw = rows[0]?.data;
  const parsed: Record<string, unknown> =
    typeof raw === "string" ? (JSON.parse(raw) as Record<string, unknown>) : ((raw as Record<string, unknown>) ?? {});
  const paused = Boolean(parsed.paused);
  const st = parsed.state;
  const state: BreakerSnapshot["state"] =
    paused ? "paused" : st === "open" || st === "half_open" || st === "closed" ? st : "closed";
  return {
    state,
    failures: Number(parsed.failures ?? 0),
    window: Number(parsed.window ?? 8),
    paused,
    reason: typeof parsed.reason === "string" ? parsed.reason : undefined,
  };
}
