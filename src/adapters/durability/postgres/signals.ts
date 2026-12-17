import type { DurabilityError, Signal, Signals } from "../../../shared/kernel/durability";
import { ok, type Result } from "../../../shared/kernel/result";
import { type PgClient, runPgTx } from "./schema";

type R<T> = Promise<Result<T, DurabilityError>>;

interface PgSignalRow {
  readonly [key: string]: unknown;
  readonly id: number | string;
  readonly run_id: string;
  readonly name: string;
  readonly payload: string | Readonly<Record<string, unknown>>;
}

function parsePayload(
  value: string | Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  return typeof value === "string"
    ? (JSON.parse(value) as Readonly<Record<string, unknown>>)
    : value;
}

export class PostgresSignals implements Signals {
  constructor(private readonly client: PgClient) {}

  async send(signal: Signal): R<void> {
    const payload = JSON.stringify(signal.payload);
    return runPgTx(this.client, async (tx) => {
      await tx.query("INSERT INTO signals (run_id, name, payload) VALUES ($1, $2, $3::jsonb)", [
        signal.runId,
        signal.name,
        payload,
      ]);
      return ok(undefined);
    });
  }

  async take(runId: string, name: string): R<Signal | null> {
    return runPgTx(this.client, async (tx) => {
      const rows = await tx.query<PgSignalRow>(
        `SELECT id, run_id, name, payload
         FROM signals
         WHERE run_id = $1 AND name = $2 AND delivered = FALSE
         ORDER BY id ASC LIMIT 1
         FOR UPDATE SKIP LOCKED`,
        [runId, name],
      );
      const row = rows[0];
      if (!row) return ok(null);
      await tx.query("UPDATE signals SET delivered = TRUE WHERE id = $1", [Number(row.id)]);
      return ok({ runId: row.run_id, name: row.name, payload: parsePayload(row.payload) });
    });
  }
}
