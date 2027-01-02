import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { SqliteDurability } from "../../adapters/durability/sqlite";
import { DurabilityCostStore } from "../../adapters/state/durability-cost-store";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { costCommand } from "./cost";

let env: TestEnv;
let db: SqliteDurability;
let store: DurabilityCostStore;

beforeEach(() => {
  env = createTestEnv();
  db = SqliteDurability.open(join(env.stateDir, "durability.db"));
  store = new DurabilityCostStore(db, env.home, () => new Date("2026-12-17T03:00:00Z"));
});
afterEach(() => {
  db[Symbol.dispose]();
  env.cleanup();
});

async function recordOutcome(id: string, cost: string, success: string) {
  const io = captureIO();
  const ctx = commandContext(io, undefined, {}, undefined, { cost: store });
  const args = ["record-outcome", id, cost, success, "opus", "fast"];
  const code = await costCommand.run(args, ctx);
  return { code, err: io.errLines.join("\n") };
}

describe("cost record-outcome validation", () => {
  test.each([
    ["AC-1", "abc", "true", "abc"],
    ["AC-1", "-5", "true", "-5"],
    ["AC-1", "12usd", "false", "12usd"],
    ["AC-2", "2.5", "maybe", "maybe"],
    ["AC-2", "2.5", "yes", "yes"],
  ])("%s: refuses cost '%s' with success '%s'", async (_ac, cost, success, named) => {
    const res = await recordOutcome("1", cost, success);
    expect(res.code).not.toBe(0);
    expect(res.err).toContain(named);
    expect(await store.readOutcomes()).toEqual([]);
  });

  test("AC-3: records only the valid costs and results, including a cost of 0", async () => {
    await recordOutcome("bad-cost", "-5", "true");
    await recordOutcome("bad-result", "2.5", "maybe");
    expect((await recordOutcome("won", "2.5", "true")).code).toBe(0);
    expect((await recordOutcome("lost", "0", "false")).code).toBe(0);
    const saved = (await store.readOutcomes())
      .map((o) => [o.pipelineId, o.costUsd, o.success, o.model, o.template])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    expect(saved).toEqual([
      ["lost", 0, false, "opus", "fast"],
      ["won", 2.5, true, "opus", "fast"],
    ]);
  });
});
