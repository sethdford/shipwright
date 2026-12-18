/**
 * Deterministic Simulation Testing (DST) for SqliteDurability (P1 Frontier).
 * Runs 100 deterministic chaos seeds × 40 randomized fault-injected operations
 * (clock skew, lease expiry, competing workers, stale fence attacks, crash/reopen,
 * and duplicate idempotency-key replays) against real SQLite WAL durability.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  type DstOp,
  type DstTraceMetrics,
  generateChaosSchedule,
  verifyDstInvariants,
} from "../../contexts/orchestration";
import { type FenceToken, idempotencyKey } from "../../shared/kernel/durability";
import { createTestEnv } from "../../testing/test-env";
import { SqliteDurability } from "./sqlite";

interface WorkerLease {
  readonly runId: string;
  readonly fence: FenceToken;
  expiresAtMs: number;
}

async function runSeedSimulation(dbPath: string, seed: number): Promise<DstTraceMetrics> {
  let clockMs = 1_700_000_000_000;
  let dur = SqliteDurability.open(dbPath, { now: () => clockMs });
  const pool = `dst-pool-${seed}`;
  const active = new Map<string, WorkerLease>();
  const staleFences: FenceToken[] = [];
  const committedSideEffects = new Set<string>();
  const runIds = new Set<string>();
  let staleAttacksAttempted = 0;
  let staleAttacksBlocked = 0;
  let sideEffectsExecuted = 0;
  let duplicateSideEffectsPrevented = 0;
  let crashesSurvived = 0;
  let activeOwnersViolationCount = 0;

  const execOp = async (op: DstOp): Promise<void> => {
    if (op.kind === "enqueue") {
      runIds.add(op.runId);
      await dur.queue.enqueue({ pool, runId: op.runId, dedupeKey: op.dedupeKey, payload: {} });
    } else if (op.kind === "claim") {
      const res = await dur.queue.claim(pool, op.workerId, op.leaseMs);
      if (res.ok && res.value) {
        for (const [otherWorker, other] of active.entries()) {
          if (other.runId === res.value.runId) {
            if (otherWorker !== op.workerId && other.expiresAtMs > clockMs) {
              activeOwnersViolationCount++;
            }
            staleFences.push(other.fence);
            active.delete(otherWorker);
          }
        }
        active.set(op.workerId, {
          runId: res.value.runId,
          fence: res.value.fence,
          expiresAtMs: clockMs + op.leaseMs,
        });
      }
    } else if (op.kind === "advance_clock") {
      clockMs += op.deltaMs;
      for (const [w, lease] of active.entries()) {
        if (lease.expiresAtMs <= clockMs) {
          staleFences.push(lease.fence);
          active.delete(w);
        }
      }
    } else if (op.kind === "heartbeat") {
      const cur = active.get(op.workerId);
      if (cur) {
        const hb = await dur.queue.heartbeat(cur.fence, op.leaseMs);
        if (hb.ok) cur.expiresAtMs = clockMs + op.leaseMs;
      }
    } else if (op.kind === "journal_append") {
      const cur = active.get(op.workerId);
      if (cur) {
        await dur.journal.append(cur.fence, {
          type: op.eventType,
          at: new Date(clockMs).toISOString(),
          data: { worker: op.workerId },
        });
      }
    } else if (op.kind === "side_effect") {
      const cur = active.get(op.workerId);
      if (cur) {
        const k = idempotencyKey(op.key);
        const begun = await dur.sideEffects.begin(cur.fence, k);
        if (begun.ok) {
          if (begun.value.state === "done") {
            duplicateSideEffectsPrevented++;
          } else {
            const done = await dur.sideEffects.finish(cur.fence, k, { ok: true });
            if (done.ok) {
              if (committedSideEffects.has(op.key)) activeOwnersViolationCount++;
              committedSideEffects.add(op.key);
              sideEffectsExecuted++;
            }
          }
        }
      }
    } else if (op.kind === "stale_fence_attack") {
      const stale = staleFences[0];
      if (stale) {
        staleAttacksAttempted++;
        const atk = await dur.journal.append(stale, {
          type: "split.brain",
          at: new Date(clockMs).toISOString(),
          data: {},
        });
        if (!atk.ok && atk.error.kind === "stale_fence") staleAttacksBlocked++;
      }
    } else if (op.kind === "complete") {
      const cur = active.get(op.workerId);
      if (cur) {
        await dur.queue.complete(cur.fence, op.outcome);
        staleFences.push(cur.fence);
        active.delete(op.workerId);
      }
    } else if (op.kind === "crash_reopen") {
      dur.close();
      dur = SqliteDurability.open(dbPath, { now: () => clockMs });
      crashesSurvived++;
    }
  };

  const schedule = generateChaosSchedule(seed, 40);
  for (const op of schedule) await execOp(op);

  let journalMonotonic = true;
  for (const runId of runIds) {
    const entries = await dur.journal.read(runId);
    if (!entries.ok) {
      journalMonotonic = false;
      continue;
    }
    let lastSeq = 0;
    for (const e of entries.value) {
      if (e.seq <= lastSeq) journalMonotonic = false;
      lastSeq = e.seq;
    }
  }
  dur.close();
  return {
    seed,
    opsExecuted: schedule.length,
    staleAttacksAttempted,
    staleAttacksBlocked,
    sideEffectsExecuted,
    duplicateSideEffectsPrevented,
    crashesSurvived,
    activeOwnersViolationCount,
    journalMonotonic,
  };
}

describe("SqliteDurability Deterministic Simulation Testing (DST)", () => {
  test("preserves single-owner leases, stale-fence rejection, idempotency, and journal monotonicity across 100 chaos seeds", async () => {
    const env = await createTestEnv();
    try {
      let totalOps = 0;
      let totalStaleBlocked = 0;
      let totalCrashes = 0;
      for (let seed = 1; seed <= 100; seed++) {
        const metrics = await runSeedSimulation(join(env.stateDir, `dst-${seed}.db`), seed);
        const audit = verifyDstInvariants(metrics);
        expect(audit.violations).toEqual([]);
        expect(audit.passed).toBe(true);
        totalOps += metrics.opsExecuted;
        totalStaleBlocked += metrics.staleAttacksBlocked;
        totalCrashes += metrics.crashesSurvived;
      }
      expect(totalOps).toBe(4200);
      expect(totalStaleBlocked).toBeGreaterThan(0);
      expect(totalCrashes).toBeGreaterThan(0);
    } finally {
      await env.cleanup();
    }
  });
});
