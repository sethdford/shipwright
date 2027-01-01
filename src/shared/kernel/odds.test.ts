import { expect, test } from "bun:test";
import { quantile, rateDifference, shrunk, wilson } from "./odds";

test("an interval gets smaller with more runs and never leaves 0 to 1", () => {
  expect(wilson(0, 0)).toEqual({ low: 0, high: 1 });
  // Known values of Wilson's interval.
  expect(wilson(8, 10).low).toBeCloseTo(0.4902, 3);
  expect(wilson(8, 10).high).toBeCloseTo(0.9433, 3);
  expect(wilson(80, 100).low).toBeGreaterThan(wilson(8, 10).low);
  expect(wilson(0, 5).low).toBe(0);
  expect(wilson(5, 5).high).toBe(1);
});

test("the difference of two rates has Newcombe's interval", () => {
  // Newcombe 1998, table II, example (a): 56/70 against 48/80.
  const d = rateDifference({ wins: 56, runs: 70 }, { wins: 48, runs: 80 });
  expect(d.gain).toBeCloseTo(0.2, 6);
  expect(d.low).toBeCloseTo(0.0524, 3);
  expect(d.high).toBeCloseTo(0.3339, 3);
  expect(rateDifference({ wins: 0, runs: 0 }, { wins: 0, runs: 0 })).toEqual({
    ...{ gain: 0, low: -1, high: 1 },
  });
});

test("few runs stay near what is usual, and quantiles need numbers", () => {
  expect(shrunk(0, 0, 0.7, 4)).toBeCloseTo(0.7);
  expect(shrunk(2, 2, 0.5, 2)).toBe(0.75);
  expect(quantile([], 0.5)).toBeNull();
  expect(quantile([5, 1, 3], 0.5)).toBe(3);
  expect(quantile([1, 2, 3], 1)).toBe(3);
});
