import { describe, expect, test } from "bun:test";
import {
  computeArchitecturalEntropy,
  mineProseRulesToAstGrep,
  synthesizeAstGrepRule,
} from "./immune-system";

describe("architectural immune system (Wave E4)", () => {
  test("compiles executable ast-grep rule YAML and valid/invalid test YAML", () => {
    const rule = synthesizeAstGrepRule({
      id: "no-raw-console",
      message: "Use structured logger",
      pattern: "console.log($ARG)",
      validCases: ["logger.info(msg)"],
      invalidCases: ["console.log(msg)"],
    });
    expect(rule.ruleYaml).toContain("id: no-raw-console");
    expect(rule.ruleYaml).toContain('pattern: "console.log($ARG)"');
    expect(rule.testYaml).toContain("valid:");
    expect(rule.testYaml).toContain("invalid:");
  });

  test("mines AGENTS.md prose constraints into tested ast-grep rules", () => {
    const prose =
      "No `eval`, F1 pure logic domain, use `createTestEnv()`, never build shell command string.";
    const rules = mineProseRulesToAstGrep(prose);
    expect(rules.length).toBeGreaterThanOrEqual(4);
    expect(rules.map((r) => r.id)).toContain("immune-no-dynamic-eval");
    expect(rules.map((r) => r.id)).toContain("immune-no-domain-random");
  });

  test("computes architectural entropy score and ranks largest monolith hotspots first", () => {
    const report = computeArchitecturalEntropy([
      { path: "src/small.ts", lines: 120 },
      { path: "src/medium.ts", lines: 240 },
      { path: "dashboard/server.ts", lines: 4621, oversizedFunctions: 7 },
    ]);
    expect(report.oversizedFiles).toBe(1);
    expect(report.hotspots[0]?.path).toBe("dashboard/server.ts");
    expect(report.refactorPlan[0]).toContain("diff-verify");
  });
});
