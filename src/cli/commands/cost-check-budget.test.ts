import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SqliteDurability } from "../../adapters/durability/sqlite";
import { DurabilityCostStore } from "../../adapters/state/durability-cost-store";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { createTestEnv } from "../../testing/test-env";
import { costCommand } from "./cost";

/** Runs `cost check-budget`; a `spent` amount sets a $10 daily budget with that much used today. */
async function check(args: string[], spent?: number) {
  const env = createTestEnv();
  try {
    using db = SqliteDurability.open(join(env.stateDir, "durability.db"));
    const cost = new DurabilityCostStore(db, env.home, () => new Date("2026-12-17T03:00:00Z"));
    const io = captureIO();
    const run = (argv: string[]) =>
      costCommand.run(argv, commandContext(io, undefined, {}, undefined, { cost }));
    if (spent !== undefined) {
      mkdirSync(join(env.home, ".shipwright"), { recursive: true });
      const budget = JSON.stringify({ enabled: true, daily_budget_usd: 10 });
      writeFileSync(join(env.home, ".shipwright", "budget.json"), budget);
      await run(["record", "1", "1", "sonnet", "build", "1", String(spent)]);
      io.outLines.length = 0;
      io.errLines.length = 0;
    }
    const code = await run(["check-budget", ...args]);
    return { code, out: io.outLines.join("\n"), err: io.errLines.join("\n") };
  } finally {
    env.cleanup();
  }
}

async function expectRefused(value: string, spent?: number) {
  const r = await check([value], spent);
  expect([value, spent, r.code > 2]).toEqual([value, spent, true]);
  expect(r.err).toContain(value);
}

test("AC-1: a bad estimate is named on stderr and exits above 2, with or without a budget", async () => {
  for (const value of ["abc", "-1", "-0.5", "5abc", "NaN"]) {
    for (const spent of [undefined, 1, 8.5, 12]) await expectRefused(value, spent);
  }
});

test("AC-2: no estimate and valid estimates keep exit codes 0, 1 and 2", async () => {
  // [arguments, spent today (undefined: no budget), exit code, output]
  const cases: [string[], number | undefined, number, RegExp][] = [
    [[], undefined, 0, /^$/],
    [["1.50"], undefined, 0, /^$/],
    [[], 1, 0, /^$/],
    [["1.50"], 1, 0, /^$/],
    [["0"], 1, 0, /^$/],
    [[".5"], 1, 0, /^$/],
    [[], 8.5, 1, /Budget warning: 85% used/],
    [["1.50"], 8.5, 1, /Budget warning: 85% used/],
    [["1.50"], 9, 2, /Budget exceeded.*estimated \$1\.50/],
    [[], 12, 2, /Budget exceeded/],
  ];
  for (const [args, spent, code, output] of cases) {
    const r = await check(args, spent);
    expect([args, spent, r.code]).toEqual([args, spent, code]);
    expect(r.out + r.err).toMatch(output);
  }
  await expectRefused("abc", 1);
});
