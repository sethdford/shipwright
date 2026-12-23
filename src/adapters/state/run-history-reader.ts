/** Reads the run history from the run journal and the older `events.jsonl` log. Never writes. */
import { Database } from "bun:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type JournalRow,
  mergeHistories,
  type RunEvent,
  toRunEvent,
  toRunEvents,
} from "../../shared/kernel/run-history";
import { type DaemonHistory, daemonHistory } from "../../shared/kernel/run-summary";
import { resolvePaths } from "../paths";

function parseObject(line: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(line);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function present<T>(value: T | null): value is T {
  return value !== null;
}

export class RunHistoryReader {
  private readonly log: string;
  private readonly db: string;

  constructor(home: string, stateDir = join(home, ".shipwright"), eventsFile?: string) {
    this.log = eventsFile || join(home, ".shipwright", "events.jsonl");
    this.db = join(stateDir, "durability.db");
  }

  static fromEnv(env: Readonly<Record<string, string | undefined>>): RunHistoryReader {
    const { home, stateDir } = resolvePaths(env);
    return new RunHistoryReader(home, stateDir, env.EVENTS_FILE);
  }

  exists(): boolean {
    return existsSync(this.log) || existsSync(this.db);
  }

  events(): readonly RunEvent[] {
    return mergeHistories(this.logEvents(), toRunEvents(this.journalRows()));
  }

  daemon(): DaemonHistory {
    return daemonHistory(this.events());
  }

  /** The issues that wait for a free worker: nobody holds a lease on them. */
  queuedIssues(): readonly number[] {
    const rows = this.query<{ payload: string }>(
      "SELECT payload FROM work_items WHERE pool IN ('daemon:approved', 'daemon:issues') AND outcome IS NULL AND expires_at <= ? ORDER BY seq",
      Date.now(),
    );
    return rows.map((row) => Number(parseObject(row.payload)?.issue)).filter(Number.isFinite);
  }

  private logEvents(): readonly RunEvent[] {
    if (!existsSync(this.log)) return [];
    return readFileSync(this.log, "utf8")
      .split("\n")
      .map(parseObject)
      .filter(present)
      .map((line) => toRunEvent(line))
      .filter(present);
  }

  private journalRows(): readonly JournalRow[] {
    const rows = this.query<{ run_id: string; type: string; at: string; data: string }>(
      "SELECT run_id, type, at, data FROM journal_entries WHERE run_id NOT LIKE 'state:%' ORDER BY at, run_id, seq",
    );
    return rows.flatMap(({ data, ...row }) => {
      const parsed = parseObject(data);
      return parsed ? [{ ...row, data: parsed }] : [];
    });
  }

  /** No database, or one that another version made, holds no history: the views then say so. */
  private query<Row>(sql: string, ...values: number[]): readonly Row[] {
    if (!existsSync(this.db)) return [];
    let db: Database | undefined;
    try {
      db = new Database(this.db, { readonly: true });
      return db.query<Row, number[]>(sql).all(...values);
    } catch {
      return [];
    } finally {
      db?.close();
    }
  }
}
