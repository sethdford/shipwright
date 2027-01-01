import { describe, expect, test } from "bun:test";
import { compare, estimate } from "./compare";
import { renderComparison } from "./report";
import type { Outcome, Trial } from "./trials";
import { renderVouching, vouchingOf } from "./vouching";

const tries = (agent: string, task: string, outcomes: readonly Outcome[], costUsd = 1): Trial[] =>
  outcomes.map((outcome) => ({
    ...{ task, agent, model: "m", outcome, ended: "finished" },
    ...{ costUsd: costUsd as number | null, minutes: 5, vouched: null, faults: null },
  }));

/** `good` tasks solved out of `all`, one try at each. */
const arm = (agent: string, good: number, all = 100): Trial[] =>
  Array.from({ length: all }, (_, i) =>
    tries(agent, `t${i}`, [i < good ? "solved" : "wrong"]),
  ).flat();

const verdict = (ours: number, theirs: number) =>
  compare(arm("shipwright", ours), arm("plain-claude", theirs)).verdict;

describe("compare", () => {
  test("calls it a win only when the ranges do not overlap, and a loss by the same rule", () => {
    expect(verdict(90, 68)).toBe("wins");
    expect(verdict(76, 68)).toBe("ahead");
    expect(verdict(70, 68)).toBe("no difference shown");
    expect(verdict(68, 76)).toBe("behind");
    expect(verdict(68, 90)).toBe("loses");
  });

  test("more tries at the same tasks do not make the range narrower when they all agree", () => {
    const once = compare(arm("shipwright", 70), arm("plain-claude", 60));
    const thrice = (agent: string, good: number) => Array(3).fill(arm(agent, good)).flat();
    const again = compare(thrice("shipwright", 70), thrice("plain-claude", 60));
    expect(again.ours.tries).toBe(300);
    expect(again.ours.solveRate).toEqual(once.ours.solveRate);
  });

  test("broken tries count for nobody, and a task without a valid try is left out for both", () => {
    const ours = [
      ...tries("shipwright", "a", ["solved", "invalid"]),
      ...tries("shipwright", "b", ["invalid"]),
    ];
    const theirs = [
      ...tries("plain-claude", "a", ["wrong"]),
      ...tries("plain-claude", "b", ["solved"]),
    ];
    const c = compare(ours, theirs);
    expect(c.leftOut).toEqual(["b"]);
    expect(c.ours).toMatchObject({ tasks: 1, tries: 1, solved: 1, invalid: 1 });
    expect(c.theirs).toMatchObject({ tasks: 1, tries: 1, wrong: 1 });
  });

  test("the cost of a solved issue includes the failed tries, and is unknown when one cost is", () => {
    const theirs = tries("plain-claude", "a", ["solved"]);
    const ours = tries("shipwright", "a", ["solved", "wrong", "gave_up"], 2);
    expect(compare(ours, theirs).ours.costPerSolved?.value).toBe(6);
    const unknown = ours.map((t, i) => (i === 0 ? { ...t, costUsd: null } : t));
    const c = compare(unknown, theirs);
    expect(c.ours.costPerSolved).toBeNull();
    expect(renderComparison(c)).toContain("unknown for 1 tries");
  });
});

test("an estimate holds its value and is the same each time", () => {
  const e = estimate([0, 1, 1, 1], (xs) => xs.reduce((a, b) => a + b, 0) / xs.length);
  expect(e.value).toBe(0.75);
  expect(e.low).toBeLessThan(0.75);
  expect(estimate([1, 1], (xs) => xs[0] ?? 0)).toEqual({ value: 1, low: 1, high: 1 });
});

test("the report says a loss as plainly as a win", () => {
  const lost = renderComparison(compare(arm("shipwright", 40), arm("plain-claude", 70)));
  expect(lost).toContain("**Plain Claude Code solves more, and the two ranges do not overlap.**");
  expect(lost).toContain("| Tries solved | 40 of 100 | 70 of 100 |");
  expect(lost).toContain("−30.0");
});

test("the report does not call Pi's result Shipwright's", () => {
  const pi = renderComparison(compare(arm("plain-pi", 70), arm("plain-claude", 40)), "Pi");
  expect(pi).toContain("**Pi solves more, and the two ranges do not overlap.**");
  expect(pi).not.toContain("Shipwright");
});

test("vouching counts only valid tries of one that says whether it is sure", () => {
  const said = (outcome: Outcome, vouched: boolean | null): Trial[] =>
    tries("shipwright-thin", "a", [outcome]).map((t) => ({ ...t, vouched }));
  const all = [
    ...said("solved", true),
    ...said("wrong", true),
    ...said("solved", false),
    ...said("invalid", true),
    ...said("solved", null),
  ];
  expect(vouchingOf(all)).toEqual({ vouched: 2, right: 1, solved: 2, judged: 3 });
  expect(renderVouching(all)).toContain("vouched for 2 of 3 changes");
});
