import { Database } from "bun:sqlite";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ActivityEvent, ActivityStore } from "../../contexts/observability";

function asStr(v: unknown): string | undefined {
  if (typeof v === "string") return v;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return undefined;
}

function parseEpoch(raw: Record<string, unknown>, fallbackIso?: string): number {
  if (typeof raw.ts_epoch === "number" && Number.isFinite(raw.ts_epoch)) return raw.ts_epoch;
  const iso = asStr(raw.ts) ?? fallbackIso;
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
}

function normalizeEvent(
  raw: Record<string, unknown>,
  fallbackType?: string,
  fallbackIso?: string,
): ActivityEvent | null {
  const type = asStr(raw.type) ?? fallbackType;
  if (!type) return null;
  const ts = asStr(raw.ts) ?? fallbackIso ?? "";
  return {
    ts,
    tsEpoch: parseEpoch(raw, fallbackIso),
    type,
    agent: asStr(raw.agent_id) ?? asStr(raw.agent) ?? "system",
    stage: asStr(raw.stage),
    team: asStr(raw.team),
    issue: asStr(raw.issue) ?? asStr(raw.issue_id),
    pipeline: asStr(raw.pipeline),
    result: asStr(raw.result),
    durationS: asStr(raw.duration_s),
    file: asStr(raw.file),
    count: asStr(raw.count),
    reason: asStr(raw.reason),
    message: asStr(raw.message),
  };
}

function parseJsonlChunk(text: string): ActivityEvent[] {
  const out: ActivityEvent[] = [];
  for (const line of text.split("\n")) {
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
  return out;
}

function readDurabilityEvents(dbPath: string): ActivityEvent[] {
  if (!existsSync(dbPath)) return [];
  const out: ActivityEvent[] = [];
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

/** Read-only activity store merging legacy `events.jsonl` and SQLite `durability.db`. */
export class FsActivityStore implements ActivityStore {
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

  async readEvents(): Promise<readonly ActivityEvent[]> {
    const jsonl = existsSync(this.eventsFile)
      ? parseJsonlChunk(readFileSync(this.eventsFile, "utf8"))
      : [];
    const db = readDurabilityEvents(this.dbFile);
    if (db.length === 0) return jsonl;
    if (jsonl.length === 0) return db;
    const seen = new Set(jsonl.map((e) => `${e.tsEpoch}|${e.type}|${e.agent}|${e.stage ?? ""}`));
    const merged = [...jsonl];
    for (const ev of db) {
      const k = `${ev.tsEpoch}|${ev.type}|${ev.agent}|${ev.stage ?? ""}`;
      if (!seen.has(k)) {
        seen.add(k);
        merged.push(ev);
      }
    }
    return merged.sort((a, b) => a.tsEpoch - b.tsEpoch);
  }

  watchEvents(onEvent: (event: ActivityEvent) => void): Promise<void> {
    let lastSize = existsSync(this.eventsFile) ? statSync(this.eventsFile).size : 0;
    return new Promise((resolve) => {
      const timer = setInterval(() => {
        if (!existsSync(this.eventsFile)) return;
        const size = statSync(this.eventsFile).size;
        if (size <= lastSize) return;
        const buf = readFileSync(this.eventsFile);
        const delta = buf.subarray(lastSize, size).toString("utf8");
        lastSize = size;
        for (const ev of parseJsonlChunk(delta)) onEvent(ev);
      }, 1000);
      const stop = () => {
        clearInterval(timer);
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
        resolve();
      };
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
    });
  }

  now(): Date {
    return this.clock();
  }
}
