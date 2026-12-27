import { describe, expect, test } from "bun:test";
import { readSaveArgs } from "./checkpoint-save-args";

describe("readSaveArgs", () => {
  test("reads --iteration in both forms, and refuses a missing or inexact number", () => {
    const cases: [string[], number | string][] = [
      [[], 0],
      [["--iteration=12"], 12],
      [["--iteration"], '""'],
      [["--iteration="], '""'],
      [["--iteration", "1e3"], '"1e3"'],
      [["--iteration", "9007199254740993"], '"9007199254740993"'],
    ];
    for (const [args, expected] of cases) {
      const read = readSaveArgs(args);
      const got = read.ok ? read.iteration : read.refusal.match(/"[^"]*"/)?.[0];
      expect({ args, got }).toEqual({ args, got: expected });
    }
  });
});
