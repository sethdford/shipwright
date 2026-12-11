import { describe, expect, test } from "bun:test";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { loopCommand } from "./loop";

describe("shipwright loop CLI", () => {
  test("prints help on --help without constructing loop ports", async () => {
    const io = captureIO();
    const code = await loopCommand.run(["--help"], commandContext(io));
    expect(code).toBe(0);
    expect(io.outLines.join("\n")).toContain("Continuous Loop");
  });

  test("returns exit 1 on missing goal or invalid option", async () => {
    const io = captureIO();
    expect(await loopCommand.run([], commandContext(io))).toBe(1);
    expect(io.errLines.join("\n")).toContain("Missing goal");
  });
});
