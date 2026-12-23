import { describe, expect, test } from "bun:test";
import { bakeIssues } from "./bake-plan";
import {
  brokenPromises,
  databaseGrowth,
  type IssueEnd,
  leaks,
  leftBehind,
  type Sample,
} from "./bake-rules";

const [planned] = bakeIssues(1, 1);
if (!planned) throw new Error("no issue was planned");
const good: IssueEnd = {
  ...planned,
  fate: "good",
  number: 5,
  end: "merged",
  openPulls: 0,
  starts: 1,
  kills: 0,
  restarts: 0,
  mergedByPerson: false,
  silentS: 20,
};
const broken = (change: Partial<IssueEnd>, retries = 1) =>
  brokenPromises({ ...good, ...change }, retries).join("\n");

describe("the promises for one issue", () => {
  test("a merged good issue breaks none", () => expect(broken({})).toBe(""));

  test.each<[Partial<IssueEnd>, string]>([
    [{ end: "unfinished" }, "was forgotten"],
    [{ end: "failed" }, "failed, but its work was good"],
    [{ fate: "outage", end: "failed" }, "failed, but its work was good"],
    [{ fate: "cheat" }, "was merged"],
    [{ fate: "broken" }, "was merged"],
    [{ openPulls: 2 }, "has 2 open pull requests"],
    [{ starts: 3 }, "was started 3 times, not 2"],
    [{ silentS: 601 }, "was silent for 601 s"],
  ])("%o is a problem", (change, says) => expect(broken(change)).toContain(says));

  test("bad work may fail, and good work may wait for a person", () => {
    expect(broken({ fate: "cheat", end: "failed" })).toBe("");
    expect(broken({ end: "waiting", openPulls: 1 })).toBe("");
  });

  test("a person's merge allows the start that finishes the issue", () => {
    expect(broken({ starts: 3, mergedByPerson: true })).toBe("");
    expect(broken({ starts: 4, mergedByPerson: true })).toContain("not 3");
  });

  test("an issue that a person let start over gets its starts again", () => {
    expect(broken({ starts: 4, restarts: 1 })).toBe("");
    expect(broken({ starts: 5, restarts: 1 })).toContain("not 4");
  });

  test("a kill allows one more start, and no setting allows more than four", () => {
    expect(broken({ starts: 3, kills: 1 })).toBe("");
    expect(broken({ starts: 5 }, 9)).toContain("not 4");
  });
});

describe("leaks", () => {
  const run = (mbAt: (i: number) => number): Sample[] =>
    Array.from({ length: 80 }, (_, i) => ({
      at: i,
      daemonMb: mbAt(i),
      processes: 10 + (i % 5),
      openFiles: 14,
    }));

  test("level use is none, whatever happened in the first half", () => {
    expect(leaks(run((i) => (i < 40 ? 300 : 100 + (i % 7))))).toEqual([]);
  });
  test("memory that keeps growing is one", () => {
    expect(leaks(run((i) => 100 + i * 10))?.join()).toContain("daemonMb grew from");
  });
  test("a short run can't tell", () => expect(leaks(run(() => 100).slice(0, 39))).toBeNull());
});

test("nothing may be left behind, except the folder of an issue that waits", () => {
  const none = { processes: 0, worktrees: 1, waiting: 1, inProgress: 0, secretCommits: [] };
  expect(leftBehind(none)).toEqual([]);
  const all = { processes: 2, worktrees: 3, waiting: 1, inProgress: 1, secretCommits: ["abc"] };
  expect(leftBehind(all)).toEqual([
    "2 processes outlived the daemon",
    "2 worktrees were left behind",
    "1 issues still have the label in-progress",
    "commit abc on GitHub holds the planted token",
  ]);
});

test("the database may grow with the issues, but not faster than that", () => {
  expect(databaseGrowth(2_048 + 200 * 10, 10)).toEqual([]);
  expect(databaseGrowth(2_048 + 200 * 10 + 1, 10).join()).toContain("for 10 issues");
});
