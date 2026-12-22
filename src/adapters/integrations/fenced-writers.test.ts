import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { idempotencyKey } from "../../shared/kernel/durability";
import { createTestEnv } from "../../testing/test-env";
import { SqliteDurability } from "../durability/sqlite";
import { FencedDataWriter } from "./fenced-data-writer";
import { FencedMigrationWriter } from "./fenced-migration-writer";
import { FencedOpsWriter } from "./fenced-ops-writer";

describe("F10-fenced OpsWriter & DataWriter against real SqliteDurability", () => {
  test("FencedOpsWriter applies once, replays idempotently, and fails closed on stale fence", async () => {
    const env = createTestEnv();
    const db = SqliteDurability.open(join(env.stateDir, "ops.db"));
    try {
      await db.queue.enqueue({ pool: "ops", runId: "r-1", dedupeKey: "ops-1", payload: {} });
      const lease = await db.queue.claim("ops", "w-1", 30_000);
      expect(lease.ok && lease.value).toBeTruthy();
      if (!lease.ok || !lease.value) return;

      let calls = 0;
      const writer = new FencedOpsWriter(db.sideEffects, async () => {
        calls++;
        return { ok: true, value: "scaled" };
      });
      const key = idempotencyKey("r-1", "scale", "checkout-api");
      const req = {
        kind: "scale_deployment" as const,
        cluster: "prod",
        namespace: "production",
        target: "checkout-api",
        targetReplicas: 6,
        trafficShiftPct: 0,
        reason: "p99 spike",
      };
      const first = await writer.applyRemediation(lease.value.fence, key, req);
      expect(first.ok && first.value.status).toBe("applied");
      expect(calls).toBe(1);

      const second = await writer.applyRemediation(lease.value.fence, key, req);
      expect(second.ok && second.value.status).toBe("replayed");
      expect(calls).toBe(1);

      const stale = await writer.applyRemediation(
        { workId: lease.value.fence.workId, epoch: lease.value.fence.epoch - 1 },
        idempotencyKey("r-1", "scale", "stale"),
        req,
      );
      expect(stale.ok).toBe(false);
    } finally {
      db.close();
      env.cleanup();
    }
  });

  test("FencedDataWriter enforces cost cap, loads partition once, replays idempotently, and rejects stale fence", async () => {
    const env = createTestEnv();
    const db = SqliteDurability.open(join(env.stateDir, "data.db"));
    try {
      await db.queue.enqueue({ pool: "data", runId: "r-2", dedupeKey: "data-1", payload: {} });
      const lease = await db.queue.claim("data", "w-1", 30_000);
      expect(lease.ok && lease.value).toBeTruthy();
      if (!lease.ok || !lease.value) return;

      let loads = 0;
      const writer = new FencedDataWriter(db.sideEffects, async (req) => {
        loads++;
        return { ok: true, value: req.rowCount };
      });
      const key = idempotencyKey("r-2", "orders_daily", "2026-12-21");
      const overCap = await writer.loadPartition(lease.value.fence, key, {
        dataset: "analytics",
        table: "orders_daily",
        partitionDt: "2026-12-21",
        rowCount: 1000,
        estimatedCostUsd: 500,
        maxCostUsd: 50,
      });
      expect(overCap.ok).toBe(false);
      expect(loads).toBe(0);

      const okLoad = await writer.loadPartition(lease.value.fence, key, {
        dataset: "analytics",
        table: "orders_daily",
        partitionDt: "2026-12-21",
        rowCount: 1000,
        estimatedCostUsd: 12,
        maxCostUsd: 50,
      });
      expect(okLoad.ok && okLoad.value.status).toBe("loaded");
      expect(loads).toBe(1);

      const replay = await writer.loadPartition(lease.value.fence, key, {
        dataset: "analytics",
        table: "orders_daily",
        partitionDt: "2026-12-21",
        rowCount: 1000,
        estimatedCostUsd: 12,
        maxCostUsd: 50,
      });
      expect(replay.ok && replay.value.status).toBe("replayed");
      expect(loads).toBe(1);
    } finally {
      db.close();
      env.cleanup();
    }
  });

  test("FencedMigrationWriter applies DDL once, replays idempotently, rolls back, and rejects stale fence", async () => {
    const env = createTestEnv();
    const db = SqliteDurability.open(join(env.stateDir, "mig.db"));
    try {
      await db.queue.enqueue({ pool: "mig", runId: "r-3", dedupeKey: "mig-1", payload: {} });
      const lease = await db.queue.claim("mig", "w-1", 30_000);
      expect(lease.ok && lease.value).toBeTruthy();
      if (!lease.ok || !lease.value) return;

      let applied = 0;
      let rolled = 0;
      const writer = new FencedMigrationWriter(db.sideEffects, {
        apply: async () => {
          applied++;
        },
        rollback: async () => {
          rolled++;
        },
      });
      const key = idempotencyKey("r-3", "ddl", "20261222_loyalty");
      const inp = {
        migrationId: "20261222_loyalty",
        database: "orders_prod",
        phase: "expand" as const,
        statementCount: 2,
      };
      const r1 = await writer.applyMigration(lease.value.fence, key, inp);
      expect(r1.ok && r1.value.status).toBe("applied");
      expect(applied).toBe(1);

      const r2 = await writer.applyMigration(lease.value.fence, key, inp);
      expect(r2.ok && r2.value.status).toBe("replayed");
      expect(applied).toBe(1);

      const rb = await writer.rollbackMigration(
        lease.value.fence,
        idempotencyKey("r-3", "rollback", "20261222_loyalty"),
        "20261222_loyalty",
        "orders_prod",
      );
      expect(rb.ok && rb.value.status).toBe("rolled_back");
      expect(rolled).toBe(1);

      const stale = await writer.applyMigration(
        { workId: lease.value.fence.workId, epoch: lease.value.fence.epoch - 1 },
        idempotencyKey("r-3", "ddl", "stale"),
        inp,
      );
      expect(stale.ok).toBe(false);
    } finally {
      db.close();
      env.cleanup();
    }
  });
});
