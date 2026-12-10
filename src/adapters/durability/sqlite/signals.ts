import type { Database } from "bun:sqlite";
import type { DurabilityError, Signal, Signals } from "../../../shared/kernel/durability";
import { ok, type Result } from "../../../shared/kernel/result";
import { runImmediate } from "./schema";

type R<T> = Promise<Result<T, DurabilityError>>;

interface SignalRow {
  readonly id: number;
  readonly run_id: string;
  readonly name: string;
  readonly payload: string;
}

export class SqliteSignals implements Signals {
  constructor(private readonly db: Database) {}

  async send(signal: Signal): R<void> {
    const encoded = JSON.stringify(signal.payload);
    return runImmediate(this.db, () => {
      this.db.run("INSERT INTO signals (run_id, name, payload) VALUES (?, ?, ?)", [
        signal.runId,
        signal.name,
        encoded,
      ]);
      return ok(undefined);
    });
  }

  async take(runId: string, name: string): R<Signal | null> {
    return runImmediate(this.db, () => {
      const row = this.db
        .query<SignalRow, [string, string]>(
          `SELECT id, run_id, name, payload FROM signals
           WHERE run_id = ? AND name = ? AND delivered = 0
           ORDER BY id ASC LIMIT 1`,
        )
        .get(runId, name);
      if (!row) return ok(null);
      this.db.run("UPDATE signals SET delivered = 1 WHERE id = ?", [row.id]);
      return ok({
        runId: row.run_id,
        name: row.name,
        payload: JSON.parse(row.payload) as Readonly<Record<string, unknown>>,
      });
    });
  }
}
