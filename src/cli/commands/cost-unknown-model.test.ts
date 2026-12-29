import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { SqliteDurability } from "../../adapters/durability/sqlite";
import { DurabilityCostStore } from "../../adapters/state/durability-cost-store";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { createTestEnv } from "../../testing/test-env";
import { costCommand } from "./cost";

async function calculate(...args: string[]) {
  const env = createTestEnv();
  try {
    using db = SqliteDurability.open(join(env.stateDir, "durability.db"));
    const cost = new DurabilityCostStore(db, env.home, () => new Date("2026-12-17T03:00:00Z"));
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, undefined, { cost });
    const code = await costCommand.run(["calculate", ...args], ctx);
    return { code, out: io.outLines.join("\n"), err: io.errLines.join("\n") };
  } finally {
    env.cleanup();
  }
}

describe("cost calculate with an unknown model", () => {
  test("AC-1: the warning names the unknown model and sonnet", async () => {
    for (const model of ["nomodel", "sonet"]) {
      const { err } = await calculate("1000000", "0", model);
      expect(err).toContain(model);
      expect(err).toMatch(/\bsonnet\b/i);
    }
  });

  test("AC-2: stdout and exit code stay those of the sonnet price", async () => {
    const first = await calculate("1000000", "0", "nomodel");
    expect([first.code, first.out]).toEqual([0, "2.0000"]);
    const second = await calculate("250000", "500000", "gpt-x");
    const sonnet = await calculate("250000", "500000", "sonnet");
    expect([second.code, second.out]).toEqual([0, sonnet.out]);
    expect(first.err).toContain("nomodel");
    expect(second.err).toContain("gpt-x");
  });

  test("AC-3: only an unknown model is warned about", async () => {
    const known = ["sonnet", "opus", "haiku", "claude-sonnet-4-6", "claude-opus-4-6"];
    for (const args of [...known.map((model) => [model]), []]) {
      const r = await calculate("1000000", "0", ...args);
      expect([args, r.code, r.err]).toEqual([args, 0, ""]);
    }
    expect((await calculate("1000000", "0", "nomodel")).err).toContain("nomodel");
  });
});
