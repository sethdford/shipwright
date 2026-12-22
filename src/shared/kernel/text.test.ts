import { describe, expect, test } from "bun:test";
import { byCodeUnit } from "./order";
import { anyOf, trimChars, trimEndChars, wordFor } from "./text";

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
