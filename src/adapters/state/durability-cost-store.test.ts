import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { err } from "../../shared/kernel/result";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { SqliteDurability } from "../durability/sqlite";
import { DurabilityCostStore } from "./durability-cost-store";

let env: TestEnv | undefined;
afterEach(() => {
  env?.cleanup();
  env = undefined;
});

describe("DurabilityCostStore", () => {
  test("persists concurrent cost records and budget durably while reading legacy JSON fallbacks", async () => {
    env = createTestEnv();
    const swDir = join(env.home, ".shipwright");
    mkdirSync(swDir, { recursive: true });
    writeFileSync(
      join(swDir, "events.jsonl"),
      `${JSON.stringify({ type: "loop.context_efficiency", raw_prompt_chars: 1000, trimmed_prompt_chars: 900, trim_ratio: 10, budget_utilization: 90 })}\n`,
    );

    using db = SqliteDurability.open(join(env.stateDir, "durability.db"));
    const store = new DurabilityCostStore(db, env.home, () => new Date("2026-12-17T03:00:00Z"));

    await store.writeBudget(50);
    expect(await store.readBudget()).toEqual({ enabled: true, rawDailyBudget: 50 });

    await Promise.all(
      [1, 2, 3, 4, 5].map((i) =>
        store.appendCostEntry({
          inputTokens: 1000,
          outputTokens: 500,
          model: "sonnet",
          stage: "build",
          issue: String(i),
          costUsd: 0.0105,
          costSource: "estimated",
          ts: "2026-12-17T03:00:00Z",
          tsEpoch: 1_797_476_400,
        }),
      ),
    );
    const entries = await store.readCostEntries();
    expect(entries.length).toBe(5);

    const ctxEvents = await store.readContextEfficiencyEvents();
    expect(ctxEvents.length).toBe(1);
    expect(ctxEvents[0]?.budgetUtilization).toBe(90);
  });

  test("a store that can't be read is an error, never 'nothing spent' or 'no budget'", async () => {
    env = createTestEnv();
    using db = SqliteDurability.open(join(env.stateDir, "durability.db"));
    const read = async () => err({ kind: "failed" as const, message: "no route to host" });
    const store = new DurabilityCostStore({ ...db, journal: { ...db.journal, read } }, env.home);
    for (const ask of [
      () => store.readBudget(),
      () => store.readCostEntries(),
      () => store.readPricing(),
      () => store.readOutcomes(),
    ])
      await expect(ask()).rejects.toThrow("no route to host");
  });
});
