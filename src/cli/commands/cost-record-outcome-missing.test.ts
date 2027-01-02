import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { SqliteDurability } from "../../adapters/durability/sqlite";
import { DurabilityCostStore } from "../../adapters/state/durability-cost-store";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { createTestEnv } from "../../testing/test-env";
import { costCommand } from "./cost";

describe("cost record-outcome with an argument left out", () => {
  test.each([
    ["no success", ["1", "2.5"]],
    ["no cost", ["1"]],
  ])("refuses %s and records nothing", async (_case, given) => {
    const env = createTestEnv();
    const db = SqliteDurability.open(join(env.stateDir, "durability.db"));
    try {
      const store = new DurabilityCostStore(db, env.home, () => new Date("2026-12-17T03:00:00Z"));
      const ctx = commandContext(captureIO(), undefined, {}, undefined, { cost: store });
      expect(await costCommand.run(["record-outcome", ...given], ctx)).not.toBe(0);
      expect(await store.readOutcomes()).toEqual([]);
    } finally {
      db[Symbol.dispose]();
      env.cleanup();
    }
  });
});
