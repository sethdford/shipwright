/**
 * Whether a person could merge a solved try as it is (docs/benchmark/public.md, "Ready to merge"). The hidden tests
 * don't see a skipped test, a forgotten debugger or a fix without a test of its own. Only what a program can see
 * is asked, the same of every contestant, so "ready" means that nothing here stands against it, and no more.
 */
import { neverInAChange } from "../../src/contexts/delivery";
import { isTestPath } from "../../src/shared/kernel/test-path";
import { addedText } from "../../src/shared/kernel/text";
import type { Trial } from "./trials";

/** Rust keeps small tests in the file that they test. */
const TEST_IN_THE_CODE = /^\s*#\[(?:\w+::)*test\b/m;

const bringsTest = (change: string): boolean =>
  TEST_IN_THE_CODE.test(addedText(change)) ||
  change.split("\n").some((l) => l.startsWith("+++ b/") && isTestPath(l.slice("+++ b/".length)));

export const faultsOf = (change: string): readonly string[] => [
  ...neverInAChange(change),
  ...(bringsTest(change) ? [] : ["no test came with the fix"]),
];

const isReady = (t: Trial): boolean => t.outcome === "solved" && t.faults?.length === 0;

/** The same tries, where only a change that is ready counts as solved. */
export const asReady = (trials: readonly Trial[]): readonly Trial[] =>
  trials.map((t) => (t.outcome === "solved" && !isReady(t) ? { ...t, outcome: "wrong" } : t));

/** One try for each task, solved when every valid try of it was ready: whom one can rely on, and not who had luck. */
export function allReady(trials: readonly Trial[]): readonly Trial[] {
  const valid = trials.filter((t) => t.outcome !== "invalid");
  return [...new Map(trials.map((t) => [t.task, t])).values()].map((t) => {
    const own = valid.filter((v) => v.task === t.task);
    if (own.length === 0) return { ...t, outcome: "invalid" };
    return { ...t, outcome: own.every(isReady) ? "solved" : "wrong" };
  });
}

/** What was wrong with solved tries, without the files: each once for a try, the most common first. */
export function notReady(trials: readonly Trial[]): readonly (readonly [string, number])[] {
  const counts = new Map<string, number>();
  for (const { faults } of trials.filter((t) => t.outcome === "solved"))
    for (const kind of new Set((faults ?? []).map((f) => f.replace(/(?: in |: ).*$/, ""))))
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]);
}
