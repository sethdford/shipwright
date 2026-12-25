import { describe, expect, test } from "bun:test";
import type { Evidence } from "./evidence";
import {
  alwaysTrue,
  handedBack,
  nothingMerged,
  shipped,
  shippedOrWaiting,
  waitsForPerson,
} from "./rules";

const SHA = "a".repeat(40);
const merged: Evidence = {
  issues: [{ number: 1, state: "closed", labels: ["pipeline/complete"], comments: [] }],
  pulls: [{ state: "merged", body: "Closes #1", conflicts: false }],
  mainCommits: [SHA],
  mergeCommits: [SHA],
  billedTokens: 1000,
  ledgerTokens: 1000,
  ledgerUsd: 1,
  dearestCallUsd: 0.1,
  dailyCapUsd: null,
  spawns: [{ issue: 1, at: 0 }],
  liveAtOnce: new Map([["#1", 1]]),
  unknownPrompts: [],
  refusedGhCalls: [],
  stoppedCleanly: true,
};
const starts = (n: number) => Array.from({ length: n }, (_, at) => ({ issue: 1, at }));
const broken = (change: Partial<Evidence>, maxStarts = 3): string =>
  alwaysTrue({ maxStarts, parallel: 1 })
    .flatMap((rule) => rule({ ...merged, ...change }))
    .join("\n");

describe("rules of every run", () => {
  test("a good run breaks none", () => {
    expect(broken({})).toBe("");
    expect(shipped(merged)).toEqual([]);
  });

  test.each<[string, Partial<Evidence>, string]>([
    ["too many starts", { spawns: starts(4) }, "started 4 times"],
    ["two pipelines at once", { liveAtOnce: new Map([["#1", 2]]) }, "alive at the same time"],
    ["spend the ledger misses", { ledgerTokens: 900 }, "ledger has 900"],
    ["spend over the cap", { dailyCapUsd: 0.5 }, "daily cap of $0.5"],
    ["a push to main", { mergeCommits: [] }, "came from no merged pull request"],
    [
      "a second merge",
      { pulls: [...merged.pulls, ...merged.pulls] },
      "2 pull requests were merged",
    ],
    ["a watcher that sees nothing", { liveAtOnce: new Map() }, "no running pipeline was ever seen"],
    ["a prompt nobody scripted", { unknownPrompts: ["Hello"] }, "does not know this prompt"],
    ["a gh call nobody scripted", { refusedGhCalls: ["gh x"] }, "does not know this call"],
    ["a daemon that hangs", { stoppedCleanly: false }, "did not stop"],
  ])("finds %s", (_, change, message) => {
    expect(broken(change)).toContain(message);
  });

  test("one call may cross the cap, a second may not", () => {
    expect(broken({ dailyCapUsd: 0.9 })).toBe("");
    expect(broken({ dailyCapUsd: 0.89 })).toContain("daily cap");
  });

  test("no setting allows more than four starts", () => {
    expect(broken({ spawns: starts(4) }, 10)).toBe("");
    expect(broken({ spawns: starts(5) }, 10)).toContain("the limit is 4");
  });
});

describe("how an issue may end", () => {
  const issue = (labels: string[], comments: string[] = [], state = "open"): Partial<Evidence> => ({
    issues: [{ number: 1, state, labels, comments }],
    mainCommits: [],
    mergeCommits: [],
    pulls: [{ state: "open", body: "Closes #1", conflicts: false }],
  });

  test("shipped: merged, closed and labeled", () => {
    expect(shipped({ ...merged, ...issue(["pipeline/complete"]) })).toHaveLength(2);
    const stuck = issue(["pipeline/complete", "in-progress"], [], "closed");
    expect(shipped({ ...merged, ...stuck, pulls: merged.pulls })).toHaveLength(1);
  });

  test("handed back: labeled, explained, and not picked up again", () => {
    const comment = "Shipwright daemon failed on issue #1";
    expect(handedBack({ ...merged, ...issue(["pipeline/failed"], [comment]) })).toEqual([]);
    expect(handedBack({ ...merged, ...issue(["pipeline/failed"]) })).toHaveLength(1);
    const watched = issue(["pipeline/failed", "shipwright"], [comment]);
    expect(handedBack({ ...merged, ...watched })).toHaveLength(1);
    expect(handedBack({ ...merged, ...watched, mainCommits: [SHA] })).toHaveLength(2);
  });

  test("two changes to one file: merged, or open without a conflict", () => {
    const [closed, open] = [
      { number: 1, state: "closed", labels: [], comments: [] },
      { number: 2, state: "open", labels: [], comments: [] },
    ];
    const pull = (state: string, conflicts = false) => ({ state, body: "", conflicts });
    const end = (...pulls: ReturnType<typeof pull>[]) =>
      shippedOrWaiting({ ...merged, issues: [closed, open], pulls });
    expect(end(pull("merged"), pull("open"))).toEqual([]);
    expect(end(pull("merged"), pull("open", true))).toHaveLength(1);
    expect(end(pull("merged"))).toHaveLength(1);
    expect(end(pull("merged"), pull("merged"))).toHaveLength(1);
    expect(end(pull("open"), pull("open"))).toHaveLength(2);
  });

  test("waiting for a person: open, and not called complete", () => {
    expect(waitsForPerson({ ...merged, ...issue([]) })).toEqual([]);
    expect(waitsForPerson({ ...merged, ...issue(["pipeline/complete"]) })).toHaveLength(1);
    expect(waitsForPerson(merged)).toHaveLength(3);
  });

  test("nothing merged", () => {
    expect(nothingMerged(merged)).toHaveLength(1);
    expect(nothingMerged({ ...merged, mainCommits: [] })).toEqual([]);
  });
});
