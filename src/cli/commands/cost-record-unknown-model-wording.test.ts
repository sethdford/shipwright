import { expect, test } from "bun:test";
import { join } from "node:path";
import { SqliteDurability } from "../../adapters/durability/sqlite";
import { DurabilityCostStore } from "../../adapters/state/durability-cost-store";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { createTestEnv } from "../../testing/test-env";
import { costCommand } from "./cost";

test("AC-1: the warning says that the named model has no price of its own", async () => {
  const env = createTestEnv();
  try {
    using db = SqliteDurability.open(join(env.stateDir, "durability.db"));
    const cost = new DurabilityCostStore(db, env.home, () => new Date("2026-12-17T03:00:00Z"));
    for (const model of ["nomodel", "gpt-x"]) {
      const io = captureIO();
      const ctx = commandContext(io, undefined, {}, undefined, { cost });
      expect(await costCommand.run(["record", "5000", "5000", model, "build"], ctx)).toBe(0);
      const warning = io.errLines.join("\n");
      expect(warning).toContain(model);
      expect(warning).toMatch(/no price of its own/i);
    }
  } finally {
    env.cleanup();
  }
});
