import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { SqliteDurability } from "../../adapters/durability/sqlite";
import { DurabilityCostStore } from "../../adapters/state/durability-cost-store";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { costCommand } from "./cost";

let env: TestEnv | undefined;
afterEach(() => {
  env?.cleanup();
  env = undefined;
});

describe("cost CLI command", () => {
  test("supports help, calculate, budget set/show, record, show --json, and unknown command", async () => {
    env = createTestEnv();
    using db = SqliteDurability.open(join(env.stateDir, "durability.db"));
    const store = new DurabilityCostStore(db, env.home, () => new Date("2026-12-17T03:00:00Z"));

    const ioHelp = captureIO();
    expect(await costCommand.run(["help"], commandContext(ioHelp))).toBe(0);
    expect(ioHelp.outLines.join("\n")).toContain("USAGE");

    const ioCalc = captureIO();
    const ctxCalc = commandContext(ioCalc, undefined, {}, undefined, { cost: store });
    expect(await costCommand.run(["calculate", "50000", "10000", "opus"], ctxCalc)).toBe(0);
    expect(ioCalc.outLines.join("\n")).toContain("0.5000");

    const ioSet = captureIO();
    expect(
      await costCommand.run(
        ["budget", "set", "50.00"],
        commandContext(ioSet, undefined, {}, undefined, { cost: store }),
      ),
    ).toBe(0);

    const ioShowBudget = captureIO();
    expect(
      await costCommand.run(
        ["budget", "show"],
        commandContext(ioShowBudget, undefined, {}, undefined, { cost: store }),
      ),
    ).toBe(0);
    expect(ioShowBudget.outLines.join("\n")).toContain("50");

    const ioRec = captureIO();
    expect(
      await costCommand.run(
        ["record", "1000", "500", "sonnet", "build", "42"],
        commandContext(ioRec, undefined, {}, undefined, { cost: store }),
      ),
    ).toBe(0);

    const ioJson = captureIO();
    expect(
      await costCommand.run(
        ["show", "--json"],
        commandContext(ioJson, undefined, {}, undefined, { cost: store }),
      ),
    ).toBe(0);
    expect(JSON.parse(ioJson.outLines.join("\n")).entries).toBe(1);

    const ioBad = captureIO();
    expect(await costCommand.run(["nonexistent"], commandContext(ioBad))).toBe(1);
  });
});
