import { describe, expect, test } from "bun:test";
import { addReport, lineTotals } from "./coverage";
import { describeFinding, meetsBar, outdated, regressions, scoreFiles } from "./score";

describe("coverage", () => {
  test("a line counts as run when any of the reports reached it", () => {
    const hits = new Map();
    addReport(hits, "SF:src/a.ts\nDA:1,0\nDA:2,3\nend_of_record\nSF:src/b.ts\nDA:1,0\n");
    addReport(hits, "SF:src/a.ts\nDA:1,1\nDA:2,0\nDA:3,0\n");
    expect(Object.fromEntries(lineTotals(hits))).toEqual({
      "src/a.ts": { covered: 2, total: 3 },
      "src/b.ts": { covered: 0, total: 1 },
    });
  });
});

describe("score", () => {
  const measured = {
    lines: new Map([
      ["a", { covered: 99, total: 100 }],
      ["b", { covered: 0, total: 100 }],
    ]),
    findings: new Map([["b", 2]]),
  };

  test("adds up every file, so an untested file pulls its command down", () => {
    expect(scoreFiles(["a"], measured)).toEqual({ coveragePct: 99, findings: 0 });
    expect(scoreFiles(["a", "b"], measured)).toEqual({ coveragePct: 49.5, findings: 2 });
  });

  test("code that was not measured is an error, and types alone need no tests", () => {
    expect(() => scoreFiles(["unknown"], measured)).toThrow("unknown was not measured");
    const types = { ...measured, lines: new Map([["t", { covered: 0, total: 0 }]]) };
    expect(scoreFiles(["t"], types).coveragePct).toBe(100);
  });

  test("the bar is 80% of the lines and no finding", () => {
    expect(meetsBar({ coveragePct: 80, findings: 0 })).toBe(true);
    expect(meetsBar({ coveragePct: 79.9, findings: 0 })).toBe(false);
    expect(meetsBar({ coveragePct: 100, findings: 1 })).toBe(false);
  });
});

describe("baseline", () => {
  const was = { old: { coveragePct: 60, findings: 5 } };

  test("a command may not get worse, beyond the noise of one point of coverage", () => {
    expect(regressions({ old: { coveragePct: 59, findings: 5 } }, was)).toEqual([]);
    expect(regressions({ old: { coveragePct: 58.9, findings: 5 } }, was)).toHaveLength(1);
    expect(regressions({ old: { coveragePct: 90, findings: 6 } }, was)).toHaveLength(1);
  });

  test("a new command must meet the bar", () => {
    const fresh = { old: was.old, fresh: { coveragePct: 70, findings: 1 } };
    expect(regressions(fresh, was)).toHaveLength(2);
  });

  test("fewer findings and removed commands must be recorded", () => {
    expect(outdated({ old: { coveragePct: 61, findings: 5 } }, was)).toEqual([]);
    expect(outdated({ old: { coveragePct: 60, findings: 4 } }, was)).toHaveLength(1);
    expect(outdated({ old: { coveragePct: 90, findings: 5 } }, was)).toEqual([]);
    expect(outdated({}, was)).toHaveLength(1);
  });
});

test("a finding is told with its place and its rule", () => {
  const message = "Simplify this regular expression";
  expect(
    describeFinding("src/a.ts", { line: 17, ruleId: "sonarjs/regex-complexity", message }),
  ).toBe("src/a.ts:17 sonarjs/regex-complexity: Simplify this regular expression");
});
