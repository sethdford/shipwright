import { describe, expect, test } from "bun:test";
import { readTestsPassing } from "./tests-passing-arg";

describe("readTestsPassing", () => {
  test("reads the = form, defaults to false, and refuses every other word", () => {
    const cases: [string[], boolean | string][] = [
      [[], false],
      [["--tests-passing=true"], true],
      [["--tests-passing=false"], false],
      [["--tests-passing="], ""],
      [["--tests-passing", ""], ""],
      [["--tests-passing", "TRUE"], "TRUE"],
      [["--tests-passing", "1"], "1"],
    ];
    for (const [args, expected] of cases) {
      const read = readTestsPassing(args);
      expect({ args, got: read.ok ? read.passing : read.value }).toEqual({ args, got: expected });
    }
  });
});
