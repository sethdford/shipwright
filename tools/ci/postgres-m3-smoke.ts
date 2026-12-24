/**
 * Live PostgreSQL 16 M3 end-to-end proof (used locally with Docker and in `.github/workflows/m3-postgres-e2e.yml`).
 * Runs real DDL migrations, fenced WorkQueue/RunJournal/Signals/SideEffects roundtrips via `PostgresDurability.connect`,
 * and verifies that `shipwright dashboard feed`, which the web dashboard shows, reads the live rows back.
 */
import { PostgresDurability } from "../../src/adapters/durability/postgres";
import { idempotencyKey } from "../../src/shared/kernel/durability";

const url = process.env.SHIPWRIGHT_POSTGRES_TEST_URL;
if (!url) {
  console.error("SHIPWRIGHT_POSTGRES_TEST_URL must be set");
  process.exit(1);
}

const dur = await PostgresDurability.connect(url);
try {
  const pool = `m3-smoke-${Date.now()}`;
  const at = new Date().toISOString();

  // 1. Fenced WorkQueue + RunJournal + SideEffects + Signals on daemon:events
  const enq = await dur.queue.enqueue({
    pool,
    runId: "daemon:events",
    dedupeKey: `${pool}:events`,
    payload: { issueNumber: 101, repo: "sethdford/shipwright" },
  });
  if (!enq.ok) throw new Error(`enqueue failed: ${enq.error.message}`);

  const claimed = await dur.queue.claim(pool, "worker-m3-1", 30_000);
  if (!claimed.ok || !claimed.value) throw new Error("claim returned empty or error");
  const lease = claimed.value;

  const stale = await dur.journal.append(
    { workId: lease.fence.workId, epoch: lease.fence.epoch - 1 },
    { type: "stale.write", at, data: { shouldFail: true } },
  );
  if (stale.ok || stale.error.kind !== "stale_fence") {
    throw new Error(`expected stale_fence rejection on Postgres, got: ${JSON.stringify(stale)}`);
  }

  const okWrite = await dur.journal.append(lease.fence, {
    type: "pipeline.completed",
    at,
    data: { issue: 101, status: "success", cost_usd: 0.42 },
  });
  if (!okWrite.ok) throw new Error(`fenced journal write failed: ${okWrite.error.message}`);

  const key = idempotencyKey("pr-comment", pool, "101");
  const b1 = await dur.sideEffects.begin(lease.fence, key);
  if (!b1.ok || b1.value.state !== "pending")
    throw new Error("sideEffects.begin did not start pending");
  const f1 = await dur.sideEffects.finish(lease.fence, key, { commentId: 9001 });
  if (!f1.ok || f1.value.state !== "done") throw new Error("sideEffects.finish failed");
  const b2 = await dur.sideEffects.begin(lease.fence, key);
  if (!b2.ok || b2.value.state !== "done")
    throw new Error("duplicate sideEffect was not deduplicated");

  const sigSend = await dur.signals.send({
    runId: "daemon:events",
    name: "hitl_approve",
    payload: { actor: "m3-smoke" },
  });
  if (!sigSend.ok) throw new Error(`signals.send failed: ${sigSend.error.message}`);
  const sigTake1 = await dur.signals.take("daemon:events", "hitl_approve");
  const sigTake2 = await dur.signals.take("daemon:events", "hitl_approve");
  if (!sigTake1.ok || !sigTake1.value || !sigTake2.ok || sigTake2.value !== null) {
    throw new Error("signal was not delivered exactly once on Postgres");
  }

  const done = await dur.queue.complete(lease.fence, "succeeded");
  if (!done.ok) throw new Error(`complete failed: ${done.error.message}`);

  // 2. What the dashboard asks for must come from this database.
  const feed = Bun.spawnSync(["scripts/sw", "dashboard", "feed"], {
    env: { ...process.env, SHIPWRIGHT_MODE: "m3", SHIPWRIGHT_DATABASE_URL: url },
  });
  if (feed.exitCode !== 0) throw new Error(`dashboard feed failed: ${feed.stderr}`);
  const shown = JSON.parse(String(feed.stdout)) as {
    events: { type: string; ts?: string; issue?: unknown }[];
  };
  const mine = shown.events.some(
    (e) => e.type === "pipeline.completed" && e.ts === at && String(e.issue) === "101",
  );
  if (!mine) throw new Error("the dashboard feed does not show the event written to Postgres");

  console.log(
    `✓ M3 PostgreSQL 16 live E2E passed: migrations, fenced WorkQueue/RunJournal/Signals/SideEffects dedup, stale-fence rejection, and the dashboard feed (${shown.events.length} events)`,
  );
} finally {
  await dur.close();
}
