import { expect, test } from "bun:test";
import { mutateLine } from "./mutation-line";

test.each([
  [
    String.raw`const NUMBER = /(--[a-z]*)[ =](?:<n>|<?\d+>?|MS|N|PCT)(?![^\s\])|])/g;`,
    String.raw`const NUMBER = /(--[a-z]*)[ =](?:<n>|<?\d+>?|N|PCT)(?![^\s\])|])/g;`,
  ],
  ["const ID = /^[a-z]+$/;", "const ID = /[a-z]+$/;"],
  ["const ID = /[a-z]+$/i;", "const ID = /[a-z]+/i;"],
  [String.raw`  return /\d+px/;`, String.raw`  return /\d*px/;`],
  ["const X = /ab|cd/;", "const X = /cd/;"],
])("a line with only a regular expression gets a wrong version (#9452): %s", (line, wrong) => {
  expect(mutateLine(line)).toMatchObject({ operator: "regex", mutatedLine: wrong });
});

test.each([
  "const half = total / count;",
  "const path = `${a}/x+/${b}`;",
  "// const X = /ab|cd/;",
  "const X = /abc/;",
  String.raw`const X = /a\+b\$/;`,
])("no wrong version: %s", (line) => {
  expect(mutateLine(line)).toBeNull();
});

test("an operator beside the expression goes first", () => {
  expect(mutateLine("  if (a === b && /x|y/.test(c)) {")?.operator).toBe("equality");
});
