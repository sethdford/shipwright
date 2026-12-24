import { describe, expect, test } from "bun:test";
import { type HoldoutCase, parseHoldoutManifest, touchesProtectedPath } from "./holdout-corpus";

const SHA = "a".repeat(40);

const makeCase = (
  id: string,
  tier: HoldoutCase["tier"],
  split: HoldoutCase["split"] = "holdout",
): HoldoutCase => ({
  id,
  issue: 10,
  problem: "Fix parser crash on empty input",
  baseSha: SHA,
  tier,
  split,
  scenarios: [{ id: "s1", description: "Empty input returns empty array", mode: "executable" }],
  oracleCommands: [["bun", "test", "./src/parser.test.ts"]],
});

describe("parseHoldoutManifest", () => {
  test("accepts a valid holdout manifest and fails closed on bad/duplicate cases", () => {
    const valid = parseHoldoutManifest({
      version: 1,
      repo: "sethdford/shipwright",
      commitSha: SHA,
      cases: [makeCase("c01", "small"), makeCase("c02", "trivial", "dev")],
    });
    expect(valid.ok).toBe(true);
    expect(valid.ok && valid.value.cases).toHaveLength(2);

    const dup = parseHoldoutManifest({
      version: 1,
      repo: "sethdford/shipwright",
      commitSha: SHA,
      cases: [makeCase("c01", "small"), makeCase("c01", "small")],
    });
    expect(dup.ok).toBe(false);

    const badSha = parseHoldoutManifest({
      version: 1,
      repo: "sethdford/shipwright",
      commitSha: "not-a-sha",
      cases: [makeCase("c01", "small")],
    });
    expect(badSha.ok).toBe(false);
  });
});

describe("protected paths", () => {
  test("detects protected path touches", () => {
    expect(
      touchesProtectedPath(["src/a.ts", ".github/workflows/ci.yml", "tools/arch/x.ts"]),
    ).toEqual([".github/workflows/ci.yml", "tools/arch/x.ts"]);
  });
});
