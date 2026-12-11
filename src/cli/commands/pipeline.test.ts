import { describe, expect, test } from "bun:test";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { pipelineCommand } from "./pipeline";

describe("shipwright pipeline CLI", () => {
  test("prints help on --help without constructing pipeline ports", async () => {
    const io = captureIO();
    const code = await pipelineCommand.run(["--help"], commandContext(io));
    expect(code).toBe(0);
    expect(io.outLines.join("\n")).toContain("shipwright pipeline");
  });

  test("rejects unknown subcommand and invalid model flags", async () => {
    const io = captureIO();
    expect(await pipelineCommand.run(["bogus"], commandContext(io))).toBe(1);
    expect(io.errLines.join("\n")).toContain("Unknown pipeline command");

    const io2 = captureIO();
    expect(
      await pipelineCommand.run(
        ["start", "--goal", "x", "--model", "bad-model"],
        commandContext(io2),
      ),
    ).toBe(1);
    expect(io2.errLines.join("\n")).toContain("config/models.json");
  });
});
