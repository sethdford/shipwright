import type { Database } from "bun:sqlite";
import type {
  DurabilityError,
  FenceToken,
  IdempotencyKey,
  SideEffectRecord,
  SideEffects,
} from "../../../shared/kernel/durability";
import { err, ok, type Result } from "../../../shared/kernel/result";
import { requireLiveFence } from "./queue";
import { runImmediate } from "./schema";

type R<T> = Promise<Result<T, DurabilityError>>;

interface EffectRow {
  readonly key: string;
  readonly state: "pending" | "done";
  readonly result: string | null;
}

function toRecord(row: EffectRow): SideEffectRecord {
  const key = row.key as IdempotencyKey;
  if (row.result === null) return { key, state: row.state };
  return {
    key,
    state: row.state,
    result: JSON.parse(row.result) as Readonly<Record<string, unknown>>,
  };
}

export class SqliteSideEffects implements SideEffects {
  constructor(
    private readonly db: Database,
    private readonly now: () => number,
  ) {}

  async begin(fence: FenceToken, key: IdempotencyKey): R<SideEffectRecord> {
    return runImmediate(this.db, () => {
      const live = requireLiveFence(this.db, fence, this.now());
      if (!live.ok) return live;
      const existing = this.db
        .query<EffectRow, [string]>("SELECT key, state, result FROM side_effects WHERE key = ?")
        .get(key);
      if (existing) return ok(toRecord(existing));
      this.db.run("INSERT INTO side_effects (key, state, result) VALUES (?, 'pending', NULL)", [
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
    return runImmediate(this.db, () => {
      const live = requireLiveFence(this.db, fence, this.now());
      if (!live.ok) return live;
      const exists = this.db
        .query<{ key: string }, [string]>("SELECT key FROM side_effects WHERE key = ?")
        .get(key);
      if (!exists) return err({ kind: "not_found", message: `side effect ${key} was never begun` });
      this.db.run("UPDATE side_effects SET state = 'done', result = ? WHERE key = ?", [
        encoded,
        key,
      ]);
      return ok({ key, state: "done", result });
    });
  }
}
