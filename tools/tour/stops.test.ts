import { describe, expect, test } from "bun:test";
import { commands } from "../../src/cli/commands";
import { fill, words } from "./stop";
import { GROUPS } from "./stops";

const visited = new Set(Object.values(GROUPS).flatMap((stops) => stops.map((s) => words(s)[0])));
const names = commands.map((command) => command.name);

describe("the tour", () => {
  test("visits every command: a new one needs a stop in tools/tour/stops.ts", () => {
    expect(names.filter((name) => !visited.has(name))).toEqual([]);
  });

  test("has no stop for a command that does not exist", () => {
    expect([...visited].filter((name) => !names.includes(name ?? ""))).toEqual([]);
  });

  test("puts what an earlier stop found into a later one, and leaves other words alone", () => {
    expect(fill(["revoke", "<token>", "<other>"], { token: "abc" })).toEqual([
      "revoke",
      "abc",
      "<other>",
    ]);
  });
});
