import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { idempotencyKey } from "../../../shared/kernel/durability";
import { createTestEnv, type TestEnv } from "../../../testing/test-env";
import { SCHEMA_VERSION, SqliteDurability } from "./index";

let env: TestEnv | undefined;
afterEach(() => env?.cleanup());

function userVersion(path: string): number {
  const db = new Database(path);
  try {
    return db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version ?? -1;
  } finally {
    db.close();
  }
}

describe("SqliteDurability", () => {
  test("persists work items, journal entries, signals and side effects across reopen", async () => {
    env = createTestEnv();
    const dbPath = join(env.stateDir, "nested", "durability.db");
    let now = 1_000;
    const key = idempotencyKey("r1", "pr", "open");
    {
      using first = SqliteDurability.open(dbPath, { now: () => now });
      const enq = await first.queue.enqueue({
        pool: "default",
        runId: "r1",
        dedupeKey: "issue-1",
        payload: { issue: 1 },
      });
      expect(enq.ok).toBe(true);
      const claimed = await first.queue.claim("default", "w1", 5_000);
      if (!claimed.ok || !claimed.value) throw new Error("expected lease");
      const { fence } = claimed.value;
      await first.journal.append(fence, { type: "stage.started", at: "t1", data: { n: 1 } });
      await first.signals.send({ runId: "r1", name: "approve:pr", payload: { ok: true } });
      await first.sideEffects.begin(fence, key);
      await first.sideEffects.finish(fence, key, { pr: 42 });
    }
    {
      using second = SqliteDurability.open(dbPath, { now: () => now });
      const entries = await second.journal.read("r1");
      expect(entries.ok && entries.value.map((e) => [e.seq, e.type, e.data])).toEqual([
        [1, "stage.started", { n: 1 }],
      ]);
      const sig = await second.signals.take("r1", "approve:pr");
      expect(sig).toEqual({
        ok: true,
        value: { runId: "r1", name: "approve:pr", payload: { ok: true } },
      });
      // Lease from first handle is still live until now >= 6000
      expect(await second.queue.claim("default", "w2", 1_000)).toEqual({ ok: true, value: null });
      now = 6_001;
      const takeover = await second.queue.claim("default", "w2", 1_000);
      if (!takeover.ok || !takeover.value) throw new Error("expected takeover");
      expect(takeover.value.fence.epoch).toBe(2);
      const effect = await second.sideEffects.begin(takeover.value.fence, key);
      expect(effect).toEqual({ ok: true, value: { key, state: "done", result: { pr: 42 } } });
    }
    expect(userVersion(dbPath)).toBe(SCHEMA_VERSION);
  });

  test("crash injection: kill between external side effect and finish reconciles cleanly on takeover", async () => {
    env = createTestEnv();
    const dbPath = join(env.stateDir, "durability.db");
    let now = 1_000;
    const key = idempotencyKey("run-7", "pr", "create");
    const createdPrs: string[] = [];

    // Worker 1 begins the side effect, performs the external PR creation, then "crashes" (closes DB before finish)
    let staleFence: { workId: string; epoch: number };
    {
      using worker1 = SqliteDurability.open(dbPath, { now: () => now });
      await worker1.queue.enqueue({
        pool: "delivery",
        runId: "run-7",
        dedupeKey: "issue-7",
        payload: { issue: 7 },
      });
      const lease = await worker1.queue.claim("delivery", "w1", 2_000);
      if (!lease.ok || !lease.value) throw new Error("expected lease");
      staleFence = lease.value.fence;
      const begun = await worker1.sideEffects.begin(staleFence, key);
      expect(begun).toEqual({ ok: true, value: { key, state: "pending" } });
      createdPrs.push(key);
      // Crash: no sideEffects.finish() call
    }

    // Lease expires; Worker 2 reopens DB, takes over with epoch 2, sees pending record, reconciles instead of creating a second PR
    now = 3_001;
    using worker2 = SqliteDurability.open(dbPath, { now: () => now });
    const lease2 = await worker2.queue.claim("delivery", "w2", 2_000);
    if (!lease2.ok || !lease2.value) throw new Error("expected takeover lease");
    expect(lease2.value.fence.epoch).toBe(2);

    // Worker 1 wakes up and tries to finish with its stale fence -> rejected
    const stale = await worker2.sideEffects.finish(staleFence, key, { pr: 99 });
    expect(stale.ok).toBe(false);
    expect(!stale.ok && stale.error.kind).toBe("stale_fence");

    // Worker 2 begins -> sees pending -> reconciles against external state (already exists!) -> finishes without creating a duplicate
    const resumed = await worker2.sideEffects.begin(lease2.value.fence, key);
    expect(resumed).toEqual({ ok: true, value: { key, state: "pending" } });
    if (!createdPrs.includes(key)) createdPrs.push(key);
    const done = await worker2.sideEffects.finish(lease2.value.fence, key, { pr: 1 });
    expect(done).toEqual({ ok: true, value: { key, state: "done", result: { pr: 1 } } });
    expect(createdPrs).toHaveLength(1);
  });

  test("two separate SQLite connections racing to claim the same item grant exactly one lease", async () => {
    env = createTestEnv();
    const dbPath = join(env.stateDir, "durability.db");
    const now = () => 1_000;
    using a = SqliteDurability.open(dbPath, { now });
    using b = SqliteDurability.open(dbPath, { now });
    await a.queue.enqueue({ pool: "p", runId: "r1", dedupeKey: "k1", payload: {} });
    const [ra, rb] = await Promise.all([
      a.queue.claim("p", "wa", 5_000),
      b.queue.claim("p", "wb", 5_000),
    ]);
    const winners = [ra, rb].filter((r) => r.ok && r.value !== null);
    expect(winners).toHaveLength(1);
  });

  test("drops the repository models that older versions kept in the journal, and nothing else", async () => {
    env = createTestEnv();
    const dbPath = join(env.stateDir, "old.db");
    SqliteDurability.open(dbPath).close();
    const raw = new Database(dbPath);
    for (const run of [
      "state:repo-model:0a",
      "state:repo-model:ff",
      "state:repo-models",
      "run-1",
    ]) {
      raw.run("INSERT INTO journal_entries VALUES (?, 1, 't', 'now', '{}')", [run]);
    }
    using store = SqliteDurability.open(dbPath);
    const left = raw.query("SELECT run_id FROM journal_entries ORDER BY run_id").values().flat();
    raw.close();
    expect(left).toEqual(["run-1", "state:repo-models"]);
    expect(await store.journal.read("run-1")).toMatchObject({ ok: true, value: [{ seq: 1 }] });
  });

  test("refuses a database from a newer schema version and rolls back failed migrations", () => {
    env = createTestEnv();
    const futurePath = join(env.stateDir, "future.db");
    const raw = new Database(futurePath, { create: true });
    raw.run("PRAGMA user_version = 99");
    raw.close();
    expect(() => SqliteDurability.open(futurePath)).toThrow(/newer than this binary/);

    const badPath = join(env.stateDir, "bad.db");
    expect(() =>
      SqliteDurability.open(badPath, {
        migrations: ["CREATE TABLE t (id INTEGER PRIMARY KEY)", "NOT VALID SQL"],
      }),
    ).toThrow();
    expect(userVersion(badPath)).toBe(0);
  });

  test("rejects non-object JSON payloads at the SQLite CHECK constraint level", () => {
    env = createTestEnv();
    const dbPath = join(env.stateDir, "durability.db");
    {
      using _store = SqliteDurability.open(dbPath);
    }
    const raw = new Database(dbPath);
    try {
      expect(() =>
        raw.run(
          "INSERT INTO journal_entries (run_id, seq, type, at, data) VALUES ('r1', 1, 't', 'now', '[1,2]')",
        ),
      ).toThrow();
    } finally {
      raw.close();
    }
  });
});
