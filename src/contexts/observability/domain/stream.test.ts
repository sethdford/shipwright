import { describe, expect, test } from "bun:test";
import {
  claudePanes,
  isStreamName,
  newLines,
  parseStream,
  renderStream,
  screenLines,
} from "./stream";

describe("streams of agent terminals", () => {
  test("finds the panes of Claude teams and nobody else's", () => {
    const listing =
      "%1|claude-web-2|builder\n%2|vim|notes\n%3|claude-api|../../etc\n%4|claude-api|\n";
    expect(claudePanes(listing)).toEqual([
      { id: "%1", team: "web", agent: "builder" },
      { id: "%3", team: "api", agent: "etc" },
      { id: "%4", team: "api", agent: "4" },
    ]);
    expect(claudePanes(listing, "web")).toHaveLength(1);
  });

  test("a name can't leave its directory", () => {
    expect(["web", "api.v2", "a-b"].every(isStreamName)).toBe(true);
    expect(["", "..", "a/b", "../x", "a b"].some(isStreamName)).toBe(false);
  });

  test("keeps only the lines that came since the last look", () => {
    expect(newLines([], ["a", "b"])).toEqual(["a", "b"]);
    expect(newLines(["a", "b"], ["a", "b"])).toEqual([]);
    expect(newLines(["a", "b", "c"], ["b", "c", "d"])).toEqual(["d"]);
    expect(newLines(["a", "b"], ["x", "y"])).toEqual(["x", "y"]);
    expect(newLines(["x", "a", "a"], ["a", "a", "a"])).toEqual(["a"]);
  });

  test("reads back what it wrote, and skips a broken line", () => {
    const lines = [{ timestamp: "t1", content: 'say "hi"' }];
    expect(parseStream(`${renderStream(lines)}{broken\n`)).toEqual(lines);
    expect(screenLines("a\n\nb\n\n\n")).toEqual(["a", "", "b"]);
    expect(screenLines("\n\n")).toEqual([]);
  });
});
