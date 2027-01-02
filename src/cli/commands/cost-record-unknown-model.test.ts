import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { SqliteDurability } from "../../adapters/durability/sqlite";
import { DurabilityCostStore } from "../../adapters/state/durability-cost-store";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { createTestEnv } from "../../testing/test-env";
import { costCommand } from "./cost";

async function record(...args: string[]) {
  const env = createTestEnv();
  try {
    using db = SqliteDurability.open(join(env.stateDir, "durability.db"));
    const cost = new DurabilityCostStore(db, env.home, () => new Date("2026-12-17T03:00:00Z"));
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, undefined, { cost });
    const code = await costCommand.run(["record", ...args], ctx);
    const entries = await cost.readCostEntries();
    return { code, err: io.errLines.join("\n"), entries };
  } finally {
    env.cleanup();
  }
}

describe("cost record with an unknown model", () => {
  test("AC-1: records the entry and warns that the model has no price of its own", async () => {
    // [model, input tokens, output tokens, estimate at the price used until now]
    const cases = [
      ["nomodel", 5000, 5000, 0.06],
      ["gpt-x", 1_000_000, 0, 2],
    ] as const;
    for (const [model, inputTokens, outputTokens, costUsd] of cases) {
      const r = await record(String(inputTokens), String(outputTokens), model, "build");
      expect(r.code).toBe(0);
      expect(r.entries).toHaveLength(1);
      expect(r.entries[0]).toMatchObject({
        inputTokens,
        outputTokens,
        model,
        stage: "build",
        costUsd,
        costSource: "estimated",
      });
      expect(r.err).toContain(model);
      expect(r.err).toMatch(/pric/i);
    }
  });

  test("AC-2: only an unknown model is warned about, not opus or other known ones", async () => {
    const known = ["opus", "sonnet", "haiku", "claude-opus-4-6", "claude-sonnet-4-6"];
    for (const rest of [...known.map((model) => [model, "build"]), []]) {
      const r = await record("5000", "5000", ...rest);
      expect([rest, r.code, r.err, r.entries.length]).toEqual([rest, 0, "", 1]);
    }
    expect((await record("5000", "5000", "nomodel", "build")).err).toContain("nomodel");
  });
});
