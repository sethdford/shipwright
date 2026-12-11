import { describe, expect, test } from "bun:test";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { createInMemoryDurability } from "../../testing/in-memory-durability";
import { fleetCommand } from "./fleet";

describe("fleet CLI command", () => {
  test("prints help on --help", async () => {
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, undefined, {
      fleet: {
        durability: createInMemoryDurability(() => 1_700_000_000_000),
        fs: {} as never,
        tmux: {} as never,
        runDiscover: async () => 0,
        now: () => 0,
        cwd: "/tmp",
        fleetDir: "/tmp",
        eventsPath: "/tmp/events.jsonl",
        scriptDir: "/tmp",
        version: "4.1.0",
      },
    });
    const rc = await fleetCommand.run(["--help"], ctx);
    expect(rc).toBe(0);
    expect(io.outLines.join("\n")).toContain("shipwright fleet");
  });
});
