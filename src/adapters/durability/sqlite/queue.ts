import type { Database } from "bun:sqlite";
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
import { asDurabilityError, runImmediate } from "./schema";

type R<T> = Promise<Result<T, DurabilityError>>;

export interface WorkRow {
  readonly seq: number;
  readonly id: string;
  readonly run_id: string;
  readonly worker_id: string;
  readonly epoch: number;
  readonly expires_at: number;
  readonly outcome: WorkOutcome | null;
  readonly payload: string;
}

const fail = (kind: DurabilityError["kind"], message: string) => err({ kind, message });

function isUniqueConstraint(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code ?? "";
  if (code === "SQLITE_CONSTRAINT_UNIQUE") return true;
  const msg = error instanceof Error ? error.message : String(error);
  return /UNIQUE constraint failed/i.test(msg);
}

/** The single fence check every fenced write runs inside its `BEGIN IMMEDIATE` transaction. */
export function requireLiveFence(
  db: Database,
  fence: FenceToken,
  nowMs: number,
): Result<WorkRow, DurabilityError> {
  const row = db
    .query<WorkRow, [string]>(
      "SELECT seq, id, run_id, worker_id, epoch, expires_at, outcome, payload FROM work_items WHERE id = ?",
    )
    .get(fence.workId);
  if (!row) return fail("not_found", `no work item ${fence.workId}`);
  if (!leaseIsLive(row.outcome !== null, row.epoch, fence.epoch, row.expires_at, nowMs)) {
    return fail("stale_fence", `epoch ${fence.epoch} is not the live lease on ${fence.workId}`);
  }
  return ok(row);
}

const leaseOf = (row: WorkRow, epoch: number, workerId: string, expiresAt: number): Lease => ({
  fence: { workId: row.id, epoch },
  runId: row.run_id,
  workerId,
  expiresAt,
  payload: JSON.parse(row.payload) as Readonly<Record<string, unknown>>,
});

export class SqliteWorkQueue implements WorkQueue {
  constructor(
    private readonly db: Database,
    private readonly now: () => number,
  ) {}

  async enqueue(item: NewWorkItem): R<string> {
    const id = randomUUID();
    const payload = JSON.stringify(item.payload);
    const notBefore = item.notBefore ?? 0;
    return runImmediate(this.db, () => {
      try {
        this.db.run(
          `INSERT INTO work_items (id, pool, run_id, dedupe_key, payload, not_before)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [id, item.pool, item.runId, item.dedupeKey, payload, notBefore],
        );
        return ok(id);
      } catch (error) {
        if (isUniqueConstraint(error)) {
          return fail("duplicate", `unfinished item already holds run ${item.runId} or dedupe key`);
        }
        return err(asDurabilityError(error));
      }
    });
  }

  async claim(
    pool: string,
    workerId: string,
    leaseMs: number,
    limits?: ClaimLimits,
  ): R<Lease | null> {
    return runImmediate(this.db, () => {
      const t = this.now();
      if (limits?.maxActive !== undefined) {
        const count = this.db
          .query<{ n: number }, [string, number]>(
            "SELECT COUNT(*) AS n FROM work_items WHERE pool = ? AND outcome IS NULL AND expires_at > ?",
          )
          .get(pool, t)?.n;
        if ((count ?? 0) >= limits.maxActive) return ok(null);
      }
      const row = this.db
        .query<WorkRow & { not_before: number }, [string, number, number]>(
          `SELECT seq, id, run_id, worker_id, epoch, expires_at, outcome, payload, not_before
           FROM work_items
           WHERE pool = ? AND outcome IS NULL AND not_before <= ? AND expires_at <= ?
           ORDER BY seq ASC LIMIT 1`,
        )
        .get(pool, t, t);
      if (!row) return ok(null);
      if (!leaseIsFree(row.outcome !== null, row.not_before, row.expires_at, t)) return ok(null);
      const epoch = nextEpoch(row.epoch);
      const expiresAt = t + leaseMs;
      this.db.run("UPDATE work_items SET epoch = ?, worker_id = ?, expires_at = ? WHERE seq = ?", [
        epoch,
        workerId,
        expiresAt,
        row.seq,
      ]);
      return ok(leaseOf(row, epoch, workerId, expiresAt));
    });
  }

  async heartbeat(fence: FenceToken, leaseMs: number): R<Lease> {
    return runImmediate(this.db, () => {
      const t = this.now();
      const live = requireLiveFence(this.db, fence, t);
      if (!live.ok) return live;
      const expiresAt = t + leaseMs;
      this.db.run("UPDATE work_items SET expires_at = ? WHERE seq = ?", [
        expiresAt,
        live.value.seq,
      ]);
      return ok(leaseOf(live.value, live.value.epoch, live.value.worker_id, expiresAt));
    });
  }

  async complete(fence: FenceToken, outcome: WorkOutcome): R<void> {
    return runImmediate(this.db, () => {
      const live = requireLiveFence(this.db, fence, this.now());
      if (!live.ok) return live;
      this.db.run("UPDATE work_items SET outcome = ? WHERE seq = ?", [outcome, live.value.seq]);
      return ok(undefined);
    });
  }

  async outcome(workId: string): R<WorkOutcome | null> {
    try {
      const row = this.db
        .query<{ outcome: WorkOutcome | null }, [string]>(
          "SELECT outcome FROM work_items WHERE id = ?",
        )
        .get(workId);
      return row ? ok(row.outcome) : fail("not_found", `no work item ${workId}`);
    } catch (error) {
      return err(asDurabilityError(error));
    }
  }
}
