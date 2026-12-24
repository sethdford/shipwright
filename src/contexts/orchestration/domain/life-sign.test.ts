import { expect, test } from "bun:test";
import { checkLife, type LifeSign, type LifeVerdict, LONGEST_QUIET_MS } from "./life-sign";

const LIMITS = { checksBeforeWarn: 2, checksBeforeKill: 4 };

/** The verdict of each check of a run that shows these marks, `everyMs` apart. */
function verdicts(marks: readonly string[], everyMs: number): readonly LifeVerdict[] {
  let sign: LifeSign | null = null;
  return marks.map((mark, i) => {
    const checked = checkLife(sign, mark, i * everyMs, LIMITS);
    sign = checked.sign;
    return checked.verdict;
  });
}

test("warns after some quiet checks and gives up after more", () => {
  const all = verdicts(["a", "a", "a", "a", "a"], LONGEST_QUIET_MS);
  expect(all).toEqual(["alive", "alive", "stalled", "stalled", "stuck"]);
});

test("any new output starts the count again", () => {
  const all = verdicts(["a", "a", "a", "b", "b", "b"], LONGEST_QUIET_MS);
  expect(all).toEqual(["alive", "alive", "stalled", "alive", "alive", "stalled"]);
});

test("fast polls do not make a long test run look stuck", () => {
  expect(verdicts(Array(100).fill("a"), 10_000).at(-1)).toBe("stalled");
});
