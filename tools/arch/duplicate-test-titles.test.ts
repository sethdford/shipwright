// Guard test (#8659): forbids duplicate test titles within the same `describe` scope
// in src and tools test files so `bun test` differential gates disambiguate failures uniquely.
import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

function listTrackedTestFiles(): readonly string[] {
  const raw = execFileSync("git", ["ls-files", "src/**/*.test.ts", "tools/**/*.test.ts"], {
    encoding: "utf8",
  });
  return raw
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

function findDuplicateTitlesInSource(source: string): readonly string[] {
  const duplicates: string[] = [];
  const seenByBlock = new Map<string, number>();
  let currentBlock = "<root>";
  for (const rawLine of source.split("\n")) {
    const line = rawLine.trim();
    const descMatch = line.match(/^describe(?:\.\w+)?\(\s*(["'`])([^"'`]+)\1/);
    if (descMatch?.[2]) {
      currentBlock = descMatch[2];
      continue;
    }
    const testMatch = line.match(/^(?:test|it)\(\s*(["'`])([^"'`]+)\1/);
    if (!testMatch?.[2]) continue;
    const title = testMatch[2];
    if (title.includes("${")) continue;
    const key = `${currentBlock} :: ${title}`;
    const count = (seenByBlock.get(key) ?? 0) + 1;
    seenByBlock.set(key, count);
    if (count === 2) duplicates.push(key);
  }
  return duplicates;
}

describe("no duplicate test titles in same scope (#8659)", () => {
  test("detects duplicate static test titles in synthetic input", () => {
    const sample = [
      'describe("suite", () => {',
      '  test("same title", () => {});',
      '  test("same title", () => {});',
      "});",
    ].join("\n");
    expect(findDuplicateTitlesInSource(sample)).toEqual(["suite :: same title"]);
  });

  test("no tracked src/ or tools/ test file declares duplicate test titles in the same describe block", () => {
    const violations: string[] = [];
    for (const file of listTrackedTestFiles()) {
      const dups = findDuplicateTitlesInSource(readFileSync(file, "utf8"));
      for (const d of dups) violations.push(`${file}: ${d}`);
    }
    expect(violations).toEqual([]);
  });
});
