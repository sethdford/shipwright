import { describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runLedgerContract } from "../../testing/contracts/run-ledger-contract";
import { FakeRunLedger } from "../../testing/fake-run-ledger";
import { createInMemoryDurability } from "../../testing/in-memory-durability";
import { createTestEnv } from "../../testing/test-env";
import { SqliteDurability } from "../durability/sqlite";
import { ArchiveRunLedger } from "./archive-run-ledger";
import { DurabilityRunLedger } from "./durability-run-ledger";

runLedgerContract("FakeRunLedger", async () => {
  const fake = new FakeRunLedger("local");
  return {
    ledger: fake,
    index: fake,
    expectedScope: "local",
    acquireFence: async (runId) => ({ workId: runId, epoch: 1 }),
  };
});

runLedgerContract("DurabilityRunLedger (InMemoryDurability)", async () => {
  const mem = createInMemoryDurability(() => Date.now());
  const adapter = new DurabilityRunLedger(mem, "local");
  let n = 0;
  return {
    ledger: adapter,
    index: adapter,
    expectedScope: "local",
    acquireFence: async (runId) => {
      n += 1;
      const pool = `ledger-${n}`;
      await mem.queue.enqueue({ pool, runId, dedupeKey: `${runId}-${n}`, payload: {} });
      const leased = await mem.queue.claim(pool, "test-worker", 60_000);
      if (!leased.ok || !leased.value) throw new Error("failed to claim test lease");
      return leased.value.fence;
    },
  };
});

runLedgerContract("DurabilityRunLedger (SqliteDurability)", async () => {
  const env = createTestEnv();
  const dbPath = join(env.root, "ledger.sqlite");
  const sqlite = SqliteDurability.open(dbPath);
  const adapter = new DurabilityRunLedger(sqlite, "local");
  let n = 0;
  return {
    ledger: adapter,
    index: adapter,
    expectedScope: "local",
    acquireFence: async (runId) => {
      n += 1;
      const pool = `ledger-${n}`;
      await sqlite.queue.enqueue({ pool, runId, dedupeKey: `${runId}-${n}`, payload: {} });
      const leased = await sqlite.queue.claim(pool, "test-worker", 60_000);
      if (!leased.ok || !leased.value) throw new Error("failed to claim sqlite lease");
      return leased.value.fence;
    },
    cleanup: () => {
      sqlite.close();
      env.cleanup();
    },
  };
});

runLedgerContract("ArchiveRunLedger (date-partitioned JSONL)", async () => {
  const env = createTestEnv();
  const rootDir = join(env.root, "ledger");
  const adapter = new ArchiveRunLedger({ rootDir, scope: "shared" });
  return {
    ledger: adapter,
    index: adapter,
    expectedScope: "shared",
    acquireFence: async (runId) => ({ workId: runId, epoch: 1 }),
    cleanup: () => env.cleanup(),
  };
});

describe("ArchiveRunLedger fail-closed guarantees (W2-08 / W2-09)", () => {
  test("fails closed on corrupt JSONL lines instead of silently dropping entries", async () => {
    const env = createTestEnv();
    try {
      const rootDir = join(env.root, "ledger");
      const dayDir = join(rootDir, "2026-10-16");
      await mkdir(dayDir, { recursive: true });
      await writeFile(join(dayDir, "run-corrupt.jsonl"), "{not valid json\n", "utf8");
      const adapter = new ArchiveRunLedger({ rootDir, scope: "shared" });
      const res = await adapter.read("run-corrupt");
      expect(res.ok).toBe(false);
    } finally {
      env.cleanup();
    }
  });

  test("fails closed when restore sentinel is required and absent (W2-09 D4)", async () => {
    const env = createTestEnv();
    try {
      const rootDir = join(env.root, "ledger");
      await mkdir(rootDir, { recursive: true });
      const adapter = new ArchiveRunLedger({
        rootDir,
        scope: "shared",
        requireRestoreSentinel: true,
      });
      const readRes = await adapter.read("run-missing-sentinel");
      const listRes = await adapter.listRuns();
      expect(readRes.ok).toBe(false);
      expect(listRes.ok).toBe(false);

      await writeFile(join(rootDir, ".restored"), "ok\n", "utf8");
      const okList = await adapter.listRuns();
      expect(okList).toEqual({ ok: true, value: [] });
    } finally {
      env.cleanup();
    }
  });
});
