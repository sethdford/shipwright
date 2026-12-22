import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkBudget } from "../../contexts/orchestration";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { DurabilityCostRecorder, LedgerBudgetChecker } from "../delivery/budget-and-cost";
import { SqliteDurability } from "../durability/sqlite";
import { DurabilityCostLedger } from "./durability-cost-ledger";
import { DurabilityCostStore } from "./durability-cost-store";

const NOW = new Date("2026-12-22T12:00:00Z");
let env: TestEnv | undefined;
afterEach(() => {
  env?.cleanup();
  env = undefined;
});

function setup() {
  env = createTestEnv();
  const vars = { HOME: env.home, SHIPWRIGHT_STATE_DIR: env.stateDir };
  const db = SqliteDurability.open(join(env.stateDir, "durability.db"));
  return {
    db,
    home: env.home,
    store: new DurabilityCostStore(db, env.home, () => NOW),
    recorder: new DurabilityCostRecorder(db, vars, () => NOW),
    checker: new LedgerBudgetChecker(vars, db, () => NOW.getTime()),
    gate: () =>
      checkBudget({ costs: new DurabilityCostLedger(db, vars.HOME), now: () => NOW.getTime() }, 0),
  };
}

const spend = (costUsd: number) => ({
  inputTokens: 1,
  outputTokens: 1,
  model: "opus",
  issueNumber: "7",
  costUsd,
});

describe("daily budget over the store `shipwright cost` writes", () => {
  test("spend over the cap stops the pipeline, the loop and the dispatch gate", async () => {
    const s = setup();
    using _db = s.db;
    await s.store.writeBudget(5);
    await s.recorder.record(spend(4));
    expect(await s.checker.checkDailyBudget()).toEqual({
      ok: true,
      value: { exhausted: false, spentUsd: 4, limitUsd: 5 },
    });

    await s.recorder.record(spend(900));
    expect(await s.checker.checkDailyBudget()).toEqual({
      ok: true,
      value: { exhausted: true, spentUsd: 904, limitUsd: 5 },
    });
    const gate = await s.gate();
    expect(gate.ok && gate.value.allowed).toBe(false);
  });

  test("no cap and no spend is allowed and says that nothing was checked", async () => {
    const s = setup();
    using _db = s.db;
    const gate = await s.gate();
    expect(gate.ok && gate.value.allowed && gate.value.noData).toBe(true);
  });

  test("a cap in an older version's JSON files still counts; a broken file is an error", async () => {
    const s = setup();
    using _db = s.db;
    const legacy = join(s.home, ".shipwright");
    mkdirSync(legacy, { recursive: true });
    writeFileSync(join(legacy, "budget.json"), '{"daily_budget_usd":3,"enabled":true}');
    await s.recorder.record(spend(3));
    const over = await s.checker.checkDailyBudget();
    expect(over.ok && over.value.exhausted).toBe(true);

    writeFileSync(join(legacy, "costs.json"), "{ not json");
    expect((await s.checker.checkDailyBudget()).ok).toBe(false);
  });
});
