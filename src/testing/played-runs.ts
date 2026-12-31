/** Runs played into a real durability store, for tests that look at the store afterwards. */
import { openDurability } from "../adapters/durability/open-durability";
import type { Durability } from "../shared/kernel/durability";

const DAYS_AGO = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const must = <T>(r: { ok: true; value: T } | { ok: false; error: unknown }): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.value;
};

/** A run of an issue that ended, or one whose worker is gone or still at work. */
async function play(
  store: Durability,
  issue: number,
  days: number,
  end: "success" | "failure" | "gone" | "live",
) {
  const runId = `run-${issue}`;
  const item = { runId, pool: "pipeline", dedupeKey: runId, payload: { issue } };
  must(await store.queue.enqueue(item));
  const lease = must(await store.queue.claim("pipeline", "w", end === "gone" ? 150 : 60_000));
  if (!lease) throw new Error("no lease");
  const write = async (type: string, data = {}) =>
    must(await store.journal.append(lease.fence, { type, at: DAYS_AGO(days), data }));
  if (end === "gone") {
    await write("pipeline.started", { issue });
    await Bun.sleep(170);
    return;
  }
  await write("pipeline.started", { issue });
  await write("pipeline.facts", { big: "x".repeat(2000) });
  if (end === "live") return;
  must(await store.signals.send({ runId, name: "go", payload: {} }));
  must(await store.signals.take(runId, "go"));
  await write("pipeline.completed", { result: end, issue });
  must(await store.queue.complete(lease.fence, end === "success" ? "succeeded" : "failed"));
}

type Played = readonly [issue: number, days: number, end: "success" | "failure" | "gone" | "live"];

/** Plays the runs into the database that `env` names. */
export async function played(env: Readonly<Record<string, string>>, ...runs: readonly Played[]) {
  const store = openDurability(env);
  try {
    for (const [issue, days, end] of runs) await play(store, issue, days, end);
  } finally {
    await store.close();
  }
}
