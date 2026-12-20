import { describe, expect, test } from "bun:test";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { FakeFileReader } from "../../testing/fake-file-reader";
import { progressCommand } from "./progress";

const snap = (index: number) => ({
  index,
  passingTests: null,
  failingTests: ["suite"],
  diffLines: 2,
  newCommits: 0,
  errorFingerprint: "execution:abc",
  loopCompleteClaimed: false,
});
const files = new FakeFileReader({
  "/h/stall.json": JSON.stringify([1, 2, 3, 4].map(snap)),
  "/h/bad.json": "{not json",
});

describe("progress assess", () => {
  test("the repeated-error history is stalled with exit 3", async () => {
    const io = captureIO();
    const code = await progressCommand.run(
      ["assess", "--history", "/h/stall.json", "--json"],
      commandContext(io, undefined, {}, files),
    );
    expect(code).toBe(3);
    expect(JSON.parse(io.outLines[0] ?? "{}")).toMatchObject({ kind: "stalled" });
  });

  test("an unparseable history is an error with exit 1, never progress", async () => {
    const io = captureIO();
    expect(
      await progressCommand.run(
        ["assess", "--history", "/h/bad.json"],
        commandContext(io, undefined, {}, files),
      ),
    ).toBe(1);
  });

  test("a missing --history is a usage error with exit 2", async () => {
    const io = captureIO();
    expect(await progressCommand.run(["assess"], commandContext(io, undefined, {}, files))).toBe(2);
  });
});
