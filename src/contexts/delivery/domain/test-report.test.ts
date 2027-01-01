import { expect, test } from "bun:test";
import {
  describeCoverage,
  readCoverage,
  readTestCounts,
  saysTestsPassed,
  testLines,
} from "./test-report";

test.each([
  ["Istanbul", "File | % Stmts | % Branch\nAll files |   90.1 |  70 |  80 |  85.71 |  ", 85.71],
  ["Bun", "File | % Funcs | % Lines | Uncovered\nAll files |  50.00 |  72.50 |", 72.5],
  ["Istanbul summary", "Statements : 90% ( 9/10 )\nLines        : 88.5% ( 8/9 )", 88.5],
  ["coverage.py", "TOTAL      500     75    85%", 85],
  ["coverage.py with branches", "TOTAL      500     75     10      2    84.5%", 84.5],
  ["go tool cover", "total:\t(statements)\t61.2%", 61.2],
  ["tarpaulin", "85.50% coverage, 171/200 lines covered", 85.5],
  ["colours", "\u001b[32mAll files\u001b[0m | 50 | 72.5 |", 72.5],
])("reads the total of %s", (_name, output, pct) => {
  expect(readCoverage(output)).toBe(pct);
});

test("a run that states no total has no coverage", () => {
  expect(readCoverage("12 pass\n0 fail")).toBeNull();
  // One package of several: not a total.
  expect(readCoverage("ok  \tapp/a\t0.1s\tcoverage: 85.0% of statements")).toBeNull();
  expect(readCoverage("All files | 50 | 720 |")).toBeNull();
});

test.each([
  ["Bun", " 368 pass\n 2 fail\n 1433 expect() calls\nRan 370 tests across 66 files.", 368, 2],
  [
    "Jest",
    "Test Suites: 1 failed, 2 total\nTests:       1 failed, 1 skipped, 3 passed, 5 total",
    3,
    1,
  ],
  ["Vitest", " Test Files  1 failed | 1 passed (2)\n      Tests  1 failed | 7 passed (8)", 7, 1],
  ["pytest", "===== 2 failed, 5 passed, 1 warning in 0.12s =====", 5, 2],
  ["pytest with colours", "\u001b[32m==== \u001b[1m5 passed\u001b[0m in 1.02s ====\u001b[0m", 5, 0],
  [
    "cargo",
    "test result: ok. 5 passed; 0 failed; 0 ignored\ntest result: ok. 2 passed; 0 failed;",
    7,
    0,
  ],
  ["Mocha", "  5 passing (12ms)\n  1 failing", 5, 1],
  ["node", "# tests 6\n# pass 5\n# fail 1", 5, 1],
])("counts the tests of %s", (_name, output, passed, failed) => {
  expect(readTestCounts(output)).toEqual({ passed, failed });
});

test("a run that states no number of tests has none", () => {
  expect(readTestCounts("ok  \tapp/a\t0.1s")).toBeNull();
  expect(readTestCounts("expected 3 passed arguments, got 2 failed")).toBeNull();
});

test("coverage is held against the template's limit", () => {
  const output = "All files | 50 | 80 |";
  expect(describeCoverage(output, 80)).toBe("80%, meets the template's 80%");
  expect(describeCoverage(output, 90)).toBe("80%, below the template's 90%");
  expect(describeCoverage("", 80)).toStartWith("not measured");
  expect(describeCoverage(output, 0)).toBe("");
});

test("the pull request names the old failures as plain text", () => {
  const v = { testCommand: "bun test", testsPassed: true };
  expect(testLines(v)).toEqual(["- **Tests (`bun test`):** PASS"]);
  const names = ["a.test.ts > `x`\n@someone", ...Array.from({ length: 21 }, (_, i) => `t${i}`)];
  const lines = testLines({ ...v, oldFailures: names, coverage: "80%" });
  expect(lines[0]).toEndWith("PASS, except 22 tests that already failed on the base branch:");
  expect(lines[1]).toBe("  - `a.test.ts > x @someone`");
  expect(lines.slice(-2)).toEqual(["  - and 2 more", "- **Coverage:** 80%"]);
});

test.each([
  ["src/a.test.ts:\n(pass) x\n 1 pass\n 0 fail", true],
  ["=== 3 passed in 0.10s ===", true],
  ["[INFO] Tests run: 2, Failures: 0, Errors: 0, Skipped: 0", true],
  ["[WARNING] Tests run: 2, Failures: 0, Errors: 0, Skipped: 2", false],
  ["[INFO] BUILD SUCCESS", false],
  ["", false],
])("%j says that tests passed: %p", (output, said) => {
  expect(saysTestsPassed(output)).toBe(said);
});
