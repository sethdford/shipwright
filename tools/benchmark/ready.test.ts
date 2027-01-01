import { describe, expect, test } from "bun:test";
import { allReady, asReady, faultsOf, notReady } from "./ready";
import { renderReady } from "./report";
import type { Outcome, Trial } from "./trials";

const diffOf = (files: Readonly<Record<string, string>>): string =>
  Object.entries(files)
    .map(([p, line]) => `diff --git a/${p} b/${p}\n--- a/${p}\n+++ b/${p}\n@@ -1 +1 @@\n+${line}`)
    .join("\n");

const trial = (task: string, outcome: Outcome, faults: readonly string[] | null = []): Trial => ({
  ...{ task, agent: "shipwright", model: "m", outcome, ended: "finished" },
  ...{ costUsd: 1, minutes: 5, vouched: null, faults },
});

describe("what keeps a change from being merged as it is", () => {
  test.each([
    ["a test file", { "src/a.go": "x", "src/a_test.go": "assert.Equal(t, 1, n)" }],
    ["a Rust test in the code", { "src/a.rs": "    #[tokio::test]" }],
  ])("nothing, when %s came with it", (_, files) => {
    expect(faultsOf(diffOf(files as unknown as Record<string, string>))).toEqual([]);
  });

  test("a fix without a test, and what nobody would leave in", () => {
    expect(faultsOf(diffOf({ "src/a.js": "debugger;" }))).toEqual([
      "a debugger breakpoint left in src/a.js",
      "no test came with the fix",
    ]);
    expect(faultsOf("")).toEqual(["no test came with the fix"]);
  });
});

describe("the second number", () => {
  const ready = trial("a", "solved");
  const careless = trial("a", "solved", ["a debugger breakpoint left in src/a.js"]);

  test("a solved try with a fault is not ready, and the others stay what they were", () => {
    const all = [ready, careless, trial("a", "wrong"), trial("a", "invalid")];
    expect(asReady(all).map((t) => t.outcome)).toEqual(["solved", "wrong", "wrong", "invalid"]);
  });

  test("a task counts when every valid try was ready; a broken try says nothing", () => {
    const outcomes = (...all: Trial[]) => allReady(all).map((t) => t.outcome);
    expect(outcomes(ready, ready, trial("a", "invalid"))).toEqual(["solved"]);
    expect(outcomes(ready, careless)).toEqual(["wrong"]);
    expect(outcomes(trial("a", "invalid"))).toEqual(["invalid"]);
  });

  test("the kinds of fault are counted once for a try, without the files", () => {
    const two = trial("b", "solved", ["skipped test added in a.ts", "skipped test added in b.ts"]);
    expect(notReady([careless, two, two, trial("c", "wrong", ["x"])])).toEqual([
      ["skipped test added", 2],
      ["a debugger breakpoint left", 1],
    ]);
  });

  test("the report shows both numbers and why, and scores nothing when a change is missing", () => {
    const theirs = [trial("a", "solved"), trial("b", "solved")];
    const shown = renderReady([careless, trial("b", "solved")], theirs);
    expect(shown).toContain("| Ready in every try of a task | 1 of 2 tasks | 2 of 2 tasks |");
    expect(shown).toContain("| a debugger breakpoint left (1) | nothing |");
    expect(renderReady([trial("a", "solved", null)], theirs)).toContain("not scored, because 1 ");
  });
});
