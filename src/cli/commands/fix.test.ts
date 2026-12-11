import { describe, expect, test } from "bun:test";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { createInMemoryDurability } from "../../testing/in-memory-durability";
import { fixCommand } from "./fix";

describe("fix CLI command", () => {
  test("prints help on --help", async () => {
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, undefined, {
      fix: {
        durability: createInMemoryDurability(() => 1_700_000_000_000),
        fs: {} as never,
        runner: { runRepoFix: async () => ({ exitCode: 0, output: "" }) },
        now: () => 0,
        fixDir: "/tmp",
        eventsPath: "/tmp/events.jsonl",
      },
    });
    const rc = await fixCommand.run(["--help"], ctx);
    expect(rc).toBe(0);
    expect(io.outLines.join("\n")).toContain("shipwright fix");
  });
});
