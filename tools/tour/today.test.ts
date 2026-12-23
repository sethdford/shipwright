import { expect, test } from "bun:test";
import { FOUR_RUNS, storyRows } from "../../src/testing/run-story";
import { dayOf, storyStart } from "./today";

const at = (time: string) => Date.parse(`2026-12-23T${time}Z`);

test.each(["00:00:00", "00:03:00", "00:24:00", "01:00:00", "14:00:00", "23:59:59"])(
  "at %s every event of the story is of today and in the past",
  (time) => {
    const { from, waitMs } = storyStart(at(time));
    const now = at(time) + waitMs;
    const times = storyRows(FOUR_RUNS, from).map((row) => Date.parse(row.at));
    expect(Math.max(...times)).toBeLessThanOrEqual(now);
    expect(dayOf(Math.min(...times))).toBe(dayOf(at(time)));
  },
);

test("only the first minutes of a day have to wait", () => {
  expect(storyStart(at("00:06:00")).waitMs).toBe(0);
  expect(storyStart(at("00:00:00")).waitMs).toBeLessThan(6 * 60_000);
});
