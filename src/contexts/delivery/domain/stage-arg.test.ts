import { describe, expect, test } from "bun:test";
import { unsafeStageArg } from "./stage-arg";

describe("unsafeStageArg", () => {
  test("names the stage to refuse, from the option or restore-context's bare argument", () => {
    const cases: [string, string[], string | undefined][] = [
      ["save", ["--stage", "compound_quality"], undefined],
      ["save", ["--stage=t-1"], undefined],
      ["save", ["--stage", "../../x"], "../../x"],
      ["save-context", ["--stage="], ""],
      ["save", ["--stage", "x\n"], "x\n"],
      ["restore-context", ["../x"], "../x"],
      ["restore-context", ["../x", "--stage", "build"], undefined],
      ["expire", ["--hours", "1.5"], undefined],
    ];
    for (const [cmd, args, expected] of cases) {
      expect({ cmd, args, got: unsafeStageArg(cmd, args) }).toEqual({ cmd, args, got: expected });
    }
  });
});
