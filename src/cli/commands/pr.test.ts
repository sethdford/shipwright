import { describe, expect, test } from "bun:test";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { createInMemoryDurability } from "../../testing/in-memory-durability";
import { prCommand } from "./pr";

describe("pr CLI command", () => {
  test("prints help on --help", async () => {
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, undefined, {
      pr: {
        durability: createInMemoryDurability(() => 1_700_000_000_000),
        reader: {} as never,
        writer: {} as never,
        config: {
          readPrLifecycleConfig: () => ({ autoMergeEnabled: false, staleDays: 14 }),
          readRiskTierRules: () => null,
        },
        appendEventLine: () => {},
        now: () => 0,
      },
    });
    const rc = await prCommand.run(["--help"], ctx);
    expect(rc).toBe(0);
    expect(io.outLines.join("\n")).toContain("review");
  });
});
