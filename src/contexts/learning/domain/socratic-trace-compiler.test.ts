import { describe, expect, test } from "bun:test";
import {
  compileTracesToBehavioralRules,
  type ExecutionFailureTrace,
  renderSocraticRulesMarkdown,
} from "./socratic-trace-compiler";

describe("Socratic-SWE Trace-Derived Behavioral Rule Compiler (arXiv:2606.07412)", () => {
  test("deduplicates recurring failure traces and ranks critical/frequent rules first", () => {
    const traces: ExecutionFailureTrace[] = [
      {
        traceId: "t-1",
        source: "cegar",
        category: "spec-weakening",
        summary: "Relaxed max retries bound without updating REQ-002",
        offendingPattern: "maxRetries > 10",
        targetPath: "src/contexts/orchestration/domain/retry.ts",
        severity: "critical",
      },
      {
        traceId: "t-2",
        source: "cegar",
        category: "spec-weakening",
        summary: "Relaxed max retries bound in second run",
        offendingPattern: "maxRetries > 10",
        targetPath: "src/contexts/delivery/domain/loop.ts",
        severity: "high",
      },
      {
        traceId: "t-3",
        source: "pcc",
        category: "satisficing",
        summary: "Added test.skip around failing holdout",
        offendingPattern: "test.skip",
        targetPath: "src/contexts/quality/domain/gate.test.ts",
        severity: "high",
      },
      {
        traceId: "t-4",
        source: "pr_review",
        category: "style",
        summary: "Missing explicit return type on exported helper",
        offendingPattern: "implicit-return",
        targetPath: "src/cli/commands/demo.ts",
        severity: "medium",
      },
    ];

    const report = compileTracesToBehavioralRules(traces);
    expect(report.inputTraces).toBe(4);
    expect(report.uniqueRules).toBe(3);
    expect(report.deduplicatedCount).toBe(1);
    expect(report.rules[0]?.ruleId).toBe("SOC-001");
    expect(report.rules[0]?.category).toBe("spec-weakening");
    expect(report.rules[0]?.recurrenceCount).toBe(2);
    expect(report.rules[0]?.severity).toBe("critical");
    expect(report.rules[0]?.affectedPaths.length).toBe(2);
    expect(report.rules[0]?.microRegressionAssertion).toContain("assertZ3InvariantHolds");

    const md = renderSocraticRulesMarkdown(report);
    expect(md).toContain("SOC-001");
    expect(md).toContain("assertPccGatePasses");
  });
});
