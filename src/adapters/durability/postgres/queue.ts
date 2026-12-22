import { randomUUID } from "node:crypto";
import type {
  ClaimLimits,
  DurabilityError,
  FenceToken,
  Lease,
  NewWorkItem,
  WorkOutcome,
  WorkQueue,
} from "../../../shared/kernel/durability";
import { err, ok, type Result } from "../../../shared/kernel/result";
import { leaseIsFree, leaseIsLive, nextEpoch } from "../../../shared/kernel/verified-core";
import {
  asPgDurabilityError,
  isPgUniqueViolation,
  type PgClient,
  type PgExecutor,
  runPgTx,
} from "./schema";

type R<T> = Promise<Result<T, DurabilityError>>;

export interface PgWorkRow {
  readonly [key: string]: unknown;
  readonly seq: number | string;
  readonly id: string;
  readonly run_id: string;
  readonly worker_id: string;
  readonly epoch: number;
  readonly expires_at: number | string;
  readonly outcome: WorkOutcome | null;
  readonly payload: string | Readonly<Record<string, unknown>>;
}

const fail = (kind: DurabilityError["kind"], message: string) => err({ kind, message });

function parseJsonObject(
  value: string | Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  if (typeof value === "string") return JSON.parse(value) as Readonly<Record<string, unknown>>;
  return value;
}

/** Deterministic 32-bit FNV-1a hash for `pg_advisory_xact_lock(pool_hash)` per-pool serialization. */
export function poolLockKey(pool: string): number {
  let hash = 2166136261;
  for (let i = 0; i < pool.length; i++) {
    hash ^= pool.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash | 0;
}

/** Single row-locked fence check run inside every Postgres durability write transaction. */
export async function requireLivePgFence(
  tx: PgExecutor,
  fence: FenceToken,
  nowMs: number,
): Promise<Result<PgWorkRow, DurabilityError>> {
  const rows = await tx.query<PgWorkRow>(
    `SELECT seq, id, run_id, worker_id, epoch, expires_at, outcome, payload
     FROM work_items WHERE id = $1 FOR UPDATE`,
    [fence.workId],
  );
  const row = rows[0];
  if (!row) return fail("not_found", `no work item ${fence.workId}`);
  const finished = row.outcome !== null;
  if (!leaseIsLive(finished, Number(row.epoch), fence.epoch, Number(row.expires_at), nowMs)) {
    return fail("stale_fence", `epoch ${fence.epoch} is not the live lease on ${fence.workId}`);
  }
  return ok(row);
}

const leaseOf = (row: PgWorkRow, epoch: number, workerId: string, expiresAt: number): Lease => ({
  fence: { workId: row.id, epoch },
  runId: row.run_id,
  workerId,
  expiresAt,
  payload: parseJsonObject(row.payload),
});

export class PostgresWorkQueue implements WorkQueue {
  constructor(
    private readonly client: PgClient,
    private readonly now: () => number,
  ) {}

  async enqueue(item: NewWorkItem): R<string> {
    const id = randomUUID();
    const payload = JSON.stringify(item.payload);
    const notBefore = item.notBefore ?? 0;
    return runPgTx(this.client, async (tx) => {
      try {
        await tx.query(
          `INSERT INTO work_items (id, pool, run_id, dedupe_key, payload, not_before)
           VALUES ($1, $2, $3, $4, $5::text::jsonb, $6)`,
          [id, item.pool, item.runId, item.dedupeKey, payload, notBefore],
        );
        return ok(id);
      } catch (error) {
        if (isPgUniqueViolation(error)) {
          return fail("duplicate", `unfinished item already holds run ${item.runId} or dedupe key`);
        }
        return err(asPgDurabilityError(error));
      }
    });
  }

  async claim(
    pool: string,
    workerId: string,
    leaseMs: number,
    limits?: ClaimLimits,
  ): R<Lease | null> {
    return runPgTx(this.client, async (tx) => {
      const t = this.now();
      if (limits?.maxActive !== undefined) {
        await tx.query("SELECT pg_advisory_xact_lock($1)", [poolLockKey(pool)]);
        const countRows = await tx.query<{ n: number | string }>(
          "SELECT COUNT(*)::int AS n FROM work_items WHERE pool = $1 AND outcome IS NULL AND expires_at > $2",
          [pool, t],
        );
        if (Number(countRows[0]?.n ?? 0) >= limits.maxActive) return ok(null);
      }
      const rows = await tx.query<PgWorkRow & { readonly not_before: number | string }>(
        `SELECT seq, id, run_id, worker_id, epoch, expires_at, outcome, payload, not_before
         FROM work_items
         WHERE pool = $1 AND outcome IS NULL AND not_before <= $2 AND expires_at <= $3
         ORDER BY seq ASC LIMIT 1
         FOR UPDATE SKIP LOCKED`,
        [pool, t, t],
      );
      const row = rows[0];
      if (!row) return ok(null);
      const [notBefore, heldUntil] = [Number(row.not_before), Number(row.expires_at)];
      if (!leaseIsFree(row.outcome !== null, notBefore, heldUntil, t)) return ok(null);
      const epoch = nextEpoch(Number(row.epoch));
      const expiresAt = t + leaseMs;
      await tx.query(
        "UPDATE work_items SET epoch = $1, worker_id = $2, expires_at = $3 WHERE seq = $4",
        [epoch, workerId, expiresAt, Number(row.seq)],
      );
      return ok(leaseOf(row, epoch, workerId, expiresAt));
    });
  }

  async heartbeat(fence: FenceToken, leaseMs: number): R<Lease> {
    return runPgTx(this.client, async (tx) => {
      const t = this.now();
      const live = await requireLivePgFence(tx, fence, t);
      if (!live.ok) return live;
      const expiresAt = t + leaseMs;
      await tx.query("UPDATE work_items SET expires_at = $1 WHERE seq = $2", [
        expiresAt,
        Number(live.value.seq),
      ]);
      return ok(leaseOf(live.value, Number(live.value.epoch), live.value.worker_id, expiresAt));
    });
  }

  async complete(fence: FenceToken, outcome: WorkOutcome): R<void> {
    return runPgTx(this.client, async (tx) => {
      const live = await requireLivePgFence(tx, fence, this.now());
      if (!live.ok) return live;
      await tx.query("UPDATE work_items SET outcome = $1 WHERE seq = $2", [
        outcome,
        Number(live.value.seq),
      ]);
      return ok(undefined);
    });
  }

  async outcome(workId: string): R<WorkOutcome | null> {
    try {
      const rows = await this.client.query<{ outcome: WorkOutcome | null }>(
        "SELECT outcome FROM work_items WHERE id = $1",
        [workId],
      );
      const row = rows[0];
      if (!row) return fail("not_found", `no work item ${workId}`);
      return ok(row.outcome);
    } catch (error) {
      return err(asPgDurabilityError(error));
    }
  }
}
