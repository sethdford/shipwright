import { expect, test } from "bun:test";
import { spreadDelay } from "./retry-spread";

const MINUTE = 60_000;
const keys = Array.from({ length: 200 }, (_, i) => `issue:${9000 + i}:attempt:1`);

test("200 runs that fail together come back spread over the extra half minute", () => {
  const perSecond = new Map<number, number>();
  for (const key of keys) {
    const second = Math.floor(spreadDelay(MINUTE, key) / 1000);
    perSecond.set(second, (perSecond.get(second) ?? 0) + 1);
  }
  expect(Math.max(...perSecond.values())).toBeLessThan(25);
  expect(perSecond.size).toBeGreaterThan(20);
});

test("no wait gets shorter, or more than half as long again", () => {
  for (const key of keys) {
    const delay = spreadDelay(MINUTE, key);
    expect(delay).toBeGreaterThanOrEqual(MINUTE);
    expect(delay).toBeLessThan(MINUTE * 1.5);
  }
});

test("the same run always gets the same time, and no wait stays none", () => {
  expect(spreadDelay(MINUTE, "issue:1")).toBe(spreadDelay(MINUTE, "issue:1"));
  expect(spreadDelay(0, "issue:1")).toBe(0);
});
