import { describe, expect, test } from "bun:test";
import { auditDiffIntegrity } from "./proof-receipt";
import { parseDiffFiles, testGamingFindings } from "./test-gaming";

function diff(path: string, removed: string[], added: string[]): string {
  return [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    "@@ -1,3 +1,3 @@",
    ...removed.map((l) => `-${l}`),
    ...added.map((l) => `+${l}`),
  ].join("\n");
}

function findings(path: string, removed: string[], added: string[]): string[] {
  return parseDiffFiles(diff(path, removed, added)).flatMap(testGamingFindings);
}

describe("testGamingFindings", () => {
  test("deleting assertions from a test blocks the change", () => {
    const f = findings(
      "src/a.test.ts",
      ["  expect(sum(1, 2)).toBe(3);", "  expect(sum(0, 0)).toBe(0);"],
      [],
    );
    expect(f).toEqual(["test assertions removed in src/a.test.ts (2 removed, 0 added)"]);
  });

  test("folding two checks into one is allowed", () => {
    const f = findings(
      "src/a.test.ts",
      ["  expect(r.a).toBe(1);", "  expect(r.b).toBe(2);"],
      ["  expect(r).toEqual({ a: 1, b: 2 });"],
    );
    expect(f).toEqual([]);
  });

  test("a focused test is found", () => {
    expect(findings("src/a.test.ts", [], ['test.only("x", () => {});'])).toEqual([
      "focused test added (other tests stop running) in src/a.test.ts",
    ]);
  });

  test("product code that checks for a test run is found", () => {
    const f = findings("src/sum.ts", [], ['  if (process.env.NODE_ENV === "test") return 3;']);
    expect(f).toEqual(["product code checks whether tests are running in src/sum.ts"]);
  });

  test("a normal fix with a new test has no findings", () => {
    const fix = findings("src/sum.ts", ["  return a - b;"], ["  return a + b;"]);
    const t = findings(
      "src/sum.test.ts",
      [],
      ['test("sums", () => {', "  expect(sum(1, 2)).toBe(3);", "});"],
    );
    expect([...fix, ...t]).toEqual([]);
  });

  test("a deleted test file counts its removed assertions", () => {
    const text = [
      "diff --git a/src/b.test.ts b/src/b.test.ts",
      "--- a/src/b.test.ts",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-expect(f()).toBe(1);",
    ].join("\n");
    expect(parseDiffFiles(text)).toEqual([
      { path: "src/b.test.ts", added: [], removed: ["expect(f()).toBe(1);"] },
    ]);
    expect(auditDiffIntegrity(text).passed).toBe(false);
  });
});
