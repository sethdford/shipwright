import { expect, test } from "bun:test";
import { didNotStart, whyNoVerdict } from "./no-verdict";

const ended = (exitCode?: number, timedOut = false) => ({ passed: false, timedOut, exitCode });

test("a command that did not start, did not finish or was killed gives no result", () => {
  expect(whyNoVerdict(ended(127))).toContain("not found");
  expect(whyNoVerdict(ended(126))).toContain("could not be run");
  expect(whyNoVerdict(ended(137))).toContain("killed");
  expect(whyNoVerdict(ended(143, true))).toContain("did not finish in time");
  expect([didNotStart(ended(127)), didNotStart(ended(127, true))]).toEqual([true, false]);
});

test("a failing and a passing run give one", () => {
  expect(whyNoVerdict(ended(1))).toBeNull();
  expect(whyNoVerdict(ended())).toBeNull();
  expect(whyNoVerdict({ passed: true, timedOut: false, exitCode: 0 })).toBeNull();
});
