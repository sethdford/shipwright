import { expect, test } from "bun:test";
import { seededRandom } from "./numbers";

test("the same seed gives the same row, another seed another one", () => {
  const row = (seed: number) => Array.from({ length: 5 }, seededRandom(seed));
  expect(row(42)).toEqual(row(42));
  expect(row(42)).not.toEqual(row(43));
  expect(row(42).every((n) => n >= 0 && n < 1)).toBe(true);
});
