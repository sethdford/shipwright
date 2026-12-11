import { describe, expect, test } from "bun:test";
import {
  checkHoldoutIsolation,
  checkPolicyEvaluable,
  type HoldoutCase,
  parseHoldoutManifest,
  scoreSatisfaction,
  stratifiedSample,
  touchesProtectedPath,
} from "./holdout-corpus";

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

describe("stratifiedSample", () => {
  test("deterministically samples proportionally across tiers for a given seed", () => {
    const corpus: HoldoutCase[] = [
      ...Array.from({ length: 6 }, (_, i) => makeCase(`t${i}`, "trivial")),
      ...Array.from({ length: 6 }, (_, i) => makeCase(`s${i}`, "small")),
      ...Array.from({ length: 6 }, (_, i) => makeCase(`m${i}`, "medium")),
      ...Array.from({ length: 6 }, (_, i) => makeCase(`l${i}`, "large")),
    ];
    const s1 = stratifiedSample(corpus, 12, 42);
    const s2 = stratifiedSample(corpus, 12, 42);
    expect(s1.map((c) => c.id)).toEqual(s2.map((c) => c.id));
    expect(s1).toHaveLength(12);
    const counts = new Map<string, number>();
    for (const c of s1) counts.set(c.tier, (counts.get(c.tier) ?? 0) + 1);
    expect(counts.get("trivial")).toBe(3);
    expect(counts.get("small")).toBe(3);
    expect(counts.get("medium")).toBe(3);
    expect(counts.get("large")).toBe(3);
  });
});

describe("satisfaction, isolation and policy evaluability", () => {
  test("computes satisfaction fraction and null on empty outcomes", () => {
    expect(scoreSatisfaction([])).toBeNull();
    expect(
      scoreSatisfaction([
        { scenarioId: "s1", met: true },
        { scenarioId: "s2", met: false },
        { scenarioId: "s3", met: true },
      ]),
    ).toBeCloseTo(2 / 3);
  });

  test("detects protected path touches and holdout isolation leaks", () => {
    expect(
      touchesProtectedPath(["src/a.ts", ".github/workflows/ci.yml", "tools/arch/x.ts"]),
    ).toEqual([".github/workflows/ci.yml", "tools/arch/x.ts"]);
    const clean = checkHoldoutIsolation(["src/a.ts"], "Implement feature X", ["HOLDOUT_CANARY_99"]);
    expect(clean.isolated).toBe(true);

    const leaked = checkHoldoutIsolation(
      ["src/a.ts", "vendor/shipwright-holdout/case1.json"],
      "Secret HOLDOUT_CANARY_99 in prompt",
      ["HOLDOUT_CANARY_99"],
    );
    expect(leaked.isolated).toBe(false);
    expect(leaked.leaks).toHaveLength(2);
  });

  test("enforces default-deny policy evaluability (W2-14)", () => {
    expect(
      checkPolicyEvaluable(["templates/pipelines/fast.json"], ["max_iterations", "model"]),
    ).toEqual({ evaluable: true, reasons: [] });

    const execCmd = checkPolicyEvaluable(["templates/pipelines/fast.json"], ["test_cmd"]);
    expect(execCmd.evaluable).toBe(false);

    const urlChange = checkPolicyEvaluable(["config/defaults.json"], ["urls.github_api"]);
    expect(urlChange.evaluable).toBe(false);

    const codeChange = checkPolicyEvaluable(["src/main.ts"], ["model"]);
    expect(codeChange.evaluable).toBe(false);
  });
});
