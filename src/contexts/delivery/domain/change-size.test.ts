import { expect, test } from "bun:test";
import { type ChangedFile, countedSize } from "./change-size";

const file = (path: string, added: number | null, deleted: number | null, more = {}) =>
  ({ path, added, deleted, ...more }) as ChangedFile;
const generated = { generated: true };

test.each<[string, ChangedFile[], [number, number] | null]>([
  ["nothing", [], [0, 0]],
  ["code counts in full", [file("src/a.ts", 5, 2), file("docs/a.md", 3, 0)], [2, 10]],
  ["added test lines don't count", [file("src/a.ts", 5, 2), file("src/a.test.ts", 90, 0)], [1, 7]],
  ["removed test lines do", [file("src/a.test.ts", 90, 151)], [0, 151]],
  [
    "a fixture and a doubtful name are no test",
    [file("tests/a.json", 4, 0), file("a.test.lua", 5, 0)],
    [2, 9],
  ],
  ["a generated doc doesn't count", [file("docs/cli.md", 400, 300, generated)], [0, 0]],
  ["the mark does nothing for code", [file("src/a.ts", 400, 300, generated)], [1, 700]],
  ["code renamed to a test counts", [file("a.test.ts", 4, 9, { oldPath: "a.ts" })], [2, 13]],
  [
    "code renamed to a generated doc counts",
    [file("a.md", 4, 9, { oldPath: "a.ts", ...generated })],
    [2, 13],
  ],
  [
    "a renamed test counts what it loses",
    [file("b.test.ts", 4, 9, { oldPath: "a.test.ts" })],
    [0, 9],
  ],
  ["a binary file makes the size unknown", [file("a.png", null, null), file("a.ts", 1, 0)], null],
])("%s", (_name, change, want) => {
  expect(countedSize(change)).toEqual(want && { files: want[0], lines: want[1] });
});
