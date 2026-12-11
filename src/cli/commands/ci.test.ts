import { describe, expect, test } from "bun:test";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { createInMemoryDurability } from "../../testing/in-memory-durability";
import { ciCommand } from "./ci";

describe("ci CLI command", () => {
  test("prints help and version", async () => {
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, undefined, {
      ci: {
        durability: createInMemoryDurability(() => 1_700_000_000_000),
        fs: {} as never,
        gitRemoteUrl: async () => null,
        appendEventLine: () => {},
        repoDir: "/repo",
        version: "4.1.0",
        now: () => 0,
      },
    });
    expect(await ciCommand.run(["--help"], ctx)).toBe(0);
    expect(io.outLines.join("\n")).toContain("COMMANDS");
    expect(await ciCommand.run(["version"], ctx)).toBe(0);
    expect(io.outLines.join("\n")).toContain("shipwright ci v4.1.0");
  });
});
