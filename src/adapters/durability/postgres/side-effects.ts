import type {
  DurabilityError,
  FenceToken,
  IdempotencyKey,
  SideEffectRecord,
  SideEffects,
} from "../../../shared/kernel/durability";
import { err, ok, type Result } from "../../../shared/kernel/result";
import { requireLivePgFence } from "./queue";
import { type PgClient, runPgTx } from "./schema";

type R<T> = Promise<Result<T, DurabilityError>>;

interface PgEffectRow {
  readonly [key: string]: unknown;
  readonly key: string;
  readonly state: "pending" | "done";
  readonly result: string | Readonly<Record<string, unknown>> | null;
}

function toRecord(row: PgEffectRow): SideEffectRecord {
  const key = row.key as IdempotencyKey;
  if (row.result === null) return { key, state: row.state };
  const result =
    typeof row.result === "string"
      ? (JSON.parse(row.result) as Readonly<Record<string, unknown>>)
      : row.result;
  return { key, state: row.state, result };
}

export class PostgresSideEffects implements SideEffects {
  constructor(
    private readonly client: PgClient,
    private readonly now: () => number,
  ) {}

  async begin(fence: FenceToken, key: IdempotencyKey): R<SideEffectRecord> {
    return runPgTx(this.client, async (tx) => {
      const live = await requireLivePgFence(tx, fence, this.now());
      if (!live.ok) return live;
      const existing = await tx.query<PgEffectRow>(
        "SELECT key, state, result FROM side_effects WHERE key = $1 FOR UPDATE",
        [key],
      );
      if (existing[0]) return ok(toRecord(existing[0]));
      await tx.query("INSERT INTO side_effects (key, state, result) VALUES ($1, 'pending', NULL)", [
        key,
      ]);
      return ok({ key, state: "pending" });
    });
  }

  async finish(
    fence: FenceToken,
    key: IdempotencyKey,
    result: Readonly<Record<string, unknown>>,
  ): R<SideEffectRecord> {
    const encoded = JSON.stringify(result);
    return runPgTx(this.client, async (tx) => {
      const live = await requireLivePgFence(tx, fence, this.now());
      if (!live.ok) return live;
      const rows = await tx.query<{ key: string }>(
        "SELECT key FROM side_effects WHERE key = $1 FOR UPDATE",
        [key],
      );
      if (!rows[0]) {
        return err({ kind: "not_found", message: `side effect ${key} was never begun` });
      }
      await tx.query(
        "UPDATE side_effects SET state = 'done', result = $1::text::jsonb WHERE key = $2",
        [encoded, key],
      );
      return ok({ key, state: "done", result });
    });
  }
}
