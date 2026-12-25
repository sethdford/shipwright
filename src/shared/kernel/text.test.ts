import { describe, expect, test } from "bun:test";
import { byCodeUnit } from "./order";
import {
  addedText,
  anyOf,
  braceBlock,
  formatDuration,
  oneLine,
  slugOf,
  trimChars,
  trimEndChars,
  wordFor,
} from "./text";

describe("text", () => {
  test("trims only the given characters, and only at the ends", () => {
    expect(trimEndChars("//a/b//", "/")).toBe("//a/b");
    expect(trimChars("-.a-b.-", "-.")).toBe("a-b");
    expect(trimChars("---", "-")).toBe("");
    expect(trimChars("", "-")).toBe("");
  });

  test("anyOf matches what any of its parts matches, and nothing else", () => {
    const either = anyOf([/^a+$/, /b(c|d)/], "i");
    expect(["aaa", "xBDx", "bc"].every((s) => either.test(s))).toBe(true);
    expect(["ab", "b", ""].some((s) => either.test(s))).toBe(false);
  });

  test("wordFor picks the word for yes or no", () => {
    expect([wordFor(true, "PASS", "FAIL"), wordFor(false, "PASS", "FAIL")]).toEqual([
      "PASS",
      "FAIL",
    ]);
  });

  test("stays fast on input that makes a regex quadratic", () => {
    const hostile = `${"-".repeat(500_000)}a${"-".repeat(500_000)}b`;
    const started = performance.now();
    expect(trimEndChars(hostile, "-")).toBe(hostile);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

test("byCodeUnit orders like Array.prototype.sort does by default", () => {
  const words = ["b", "a", "B", "é", "a1", "a", "Z", "😀", "\uffff"];
  expect([...words].sort(byCodeUnit)).toEqual([...words].sort());
});

test("formatDuration names hours only when there are some", () => {
  expect([45, 125, 3665, -3, 59.9].map(formatDuration)).toEqual([
    "45s",
    "2m 5s",
    "1h 1m 5s",
    "0s",
    "59s",
  ]);
});

test("oneLine joins lines and cuts at the limit", () => {
  expect(oneLine(" a\n  b ", 10)).toBe("a b");
  expect(oneLine("abcdef", 4)).toBe("abc…");
});

test("addedText keeps what a diff adds, and a text that is no diff", () => {
  expect(addedText("+++ b/x.ts\n@@ -1 +1,2 @@\n-old\n+new\n+two\n same")).toBe("new\ntwo");
  expect(addedText("+ a list item\nplain")).toBe("+ a list item\nplain");
});

test("braceBlock ends at the brace that closes the block", () => {
  expect(braceBlock("f() { a { b } c } d", 4)).toBe("{ a { b } c }");
  expect(braceBlock("f() { open", 4)).toBe("{ open");
});

test("slugOf makes a short name", () => {
  expect(slugOf("Fix: the  Login!")).toBe("fix-the-login");
  expect(slugOf("a".repeat(50))).toHaveLength(32);
});
