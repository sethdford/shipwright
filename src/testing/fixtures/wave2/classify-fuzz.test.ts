import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { escalationsOf, fuzzCorpus } from "./classify-fuzz";

describe("the #8709 fuzz corpus", () => {
  const rows = fuzzCorpus();

  test("has 1786 rows in a fixed order", () => {
    expect(rows.length).toBe(1786);
    expect(fuzzCorpus()).toEqual(rows);
  });

  test("every row escalates as recorded", () => {
    const recorded = readFileSync(new URL("classify-fuzz.txt", import.meta.url), "utf8")
      .split("\n")
      .join("");
    expect(recorded.length).toBe(rows.length);
    const got = escalationsOf(rows);
    const wrong = rows.filter((_, i) => got[i] !== recorded[i]);
    expect(wrong).toEqual([]);
  });
});
