import { expect, test } from "bun:test";
import { clamp01, seededRandom } from "./numbers";

test("clamp01 keeps a share between 0 and 1", () => {
  expect([-1, 0.4, 7, Number.NaN, Number.POSITIVE_INFINITY].map(clamp01)).toEqual([
    0, 0.4, 1, 0, 0,
  ]);
});

test("the same seed gives the same row, another seed another one", () => {
  const row = (seed: number) => Array.from({ length: 5 }, seededRandom(seed));
  expect(row(42)).toEqual(row(42));
  expect(row(42)).not.toEqual(row(43));
  expect(row(42).every((n) => n >= 0 && n < 1)).toBe(true);
});
