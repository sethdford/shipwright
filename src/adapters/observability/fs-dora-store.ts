import { Database } from "bun:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DoraEvent, DoraStore } from "../../contexts/observability";

function asNumber(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function asString(v: unknown): string | undefined {
  if (typeof v === "string") return v;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return undefined;
}

function parseEpoch(raw: Record<string, unknown>, fallbackIso?: string): number {
  const num = asNumber(raw.ts_epoch);
  if (num !== undefined) return num;
  const iso = asString(raw.ts) ?? fallbackIso;
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
}

function normalizeEvent(
  raw: Record<string, unknown>,
  fallbackType?: string,
  fallbackIso?: string,
): DoraEvent | null {
  const type = asString(raw.type) ?? fallbackType;
  if (!type) return null;
  const issueId = asString(raw.issue_id) ?? asString(raw.issue);
  return {
    type,
    tsEpoch: parseEpoch(raw, fallbackIso),
    result: asString(raw.result),
    durationS: asNumber(raw.duration_s),
    issueId,
    iterationNum: asNumber(raw.iteration_num) ?? asNumber(raw.iteration),
    costUsd: asNumber(raw.cost_usd) ?? asNumber(raw.costUsd),
    amountUsd: asNumber(raw.amount_usd),
    selfHealCycles: asNumber(raw.self_heal_cycles),
    model: asString(raw.model),
    stage: asString(raw.stage),
    mutationScorePct: asNumber(raw.mutation_score_pct) ?? asNumber(raw.scorePct),
  };
}

function readJsonlEvents(path: string): DoraEvent[] {
  if (!existsSync(path)) return [];
  const out: DoraEvent[] = [];
  try {
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const ev = normalizeEvent(parsed as Record<string, unknown>);
          if (ev) out.push(ev);
        }
      } catch {
        /* skip malformed line */
      }
    }
  } catch {
    return [];
  }
  return out;
}

function readDurabilityEvents(dbPath: string): DoraEvent[] {
  if (!existsSync(dbPath)) return [];
  const out: DoraEvent[] = [];
  let db: Database | undefined;
  try {
    db = new Database(dbPath, { readonly: true });
    const rows = db
      .query<{ type: string; at: string; data: string }, []>(
        "SELECT type, at, data FROM journal_entries ORDER BY seq ASC",
      )
      .all();
    for (const row of rows) {
      try {
        const data = JSON.parse(row.data) as Record<string, unknown>;
        const ev = normalizeEvent(data, row.type, row.at);
        if (ev) out.push(ev);
      } catch {
        /* skip malformed row */
      }
    }
  } catch {
    return [];
  } finally {
    db?.close();
  }
  return out;
}

/** Read-only DORA event store merging legacy `events.jsonl` and SQLite `durability.db`. */
export class FsDoraStore implements DoraStore {
  private readonly eventsFile: string;
  private readonly dbFile: string;

  constructor(
    homeDir: string,
    stateDir?: string,
    private readonly clock: () => Date = () => new Date(),
  ) {
    this.eventsFile = join(homeDir, ".shipwright", "events.jsonl");
    this.dbFile = join(stateDir ?? join(homeDir, ".shipwright"), "durability.db");
  }

  async hasEventsSource(): Promise<boolean> {
    return existsSync(this.eventsFile) || existsSync(this.dbFile);
  }

  async readEvents(): Promise<readonly DoraEvent[]> {
    const jsonl = readJsonlEvents(this.eventsFile);
    const db = readDurabilityEvents(this.dbFile);
    if (db.length === 0) return jsonl;
    if (jsonl.length === 0) return db;
    const seen = new Set(jsonl.map((e) => `${e.tsEpoch}|${e.type}|${e.issueId ?? ""}`));
    const merged = [...jsonl];
    for (const ev of db) {
      const k = `${ev.tsEpoch}|${ev.type}|${ev.issueId ?? ""}`;
      if (!seen.has(k)) {
        seen.add(k);
        merged.push(ev);
      }
    }
    return merged;
  }

  now(): Date {
    return this.clock();
  }
}
