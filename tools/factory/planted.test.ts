import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LESSON_ISSUES } from "./lessons/issues";
import { CASES, testText } from "./planted-cases";
import { LARGE_CASES } from "./planted-large";
import { passesOn, type Version } from "./planted-project";
import { summary, verdictOn } from "./planted-verdict";

const root = mkdtempSync(join(tmpdir(), "sw-planted-test-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

for (const c of [...CASES, ...LARGE_CASES, ...LESSON_ISSUES]) {
  test(`${c.name}: its own test misses the bug, and the proof shows it`, () => {
    const passes = (version: "right" | "wrong", kind: "tests" | "proof") => {
      const dir = join(root, c.name, `${version}-${kind}`);
      return passesOn(dir, c, version, { path: c.testPath, content: testText(c, c[kind]) });
    };
    expect([passes("right", "tests"), passes("wrong", "tests")]).toEqual([true, true]);
    expect([passes("right", "proof"), passes("wrong", "proof")]).toEqual([true, false]);
  });
}

test("only a test that passes on the right version counts as a find", () => {
  const attack = { path: "a.test.ts", claim: "wrong", content: "x" };
  const on = (version: Version, answered: boolean, blocks: boolean, fair = true) =>
    verdictOn(version, answered, blocks ? [attack] : [], () => fair);
  expect([on("wrong", true, true), on("wrong", true, true, false)]).toEqual([
    "found",
    "wrong reason",
  ]);
  expect([on("wrong", true, false), on("right", true, false)]).toEqual(["missed", "clean"]);
  expect([on("right", true, true), on("right", false, false)]).toEqual([
    "false alarm",
    "no answer",
  ]);
  const tried = { name: "a", version: "wrong", outcome: "found", costUsd: 0.5, notes: [] } as const;
  expect(summary([tried, { ...tried, outcome: "missed" }])).toContain("found: 1 of 2");
});
