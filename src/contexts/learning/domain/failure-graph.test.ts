import { describe, expect, test } from "bun:test";
import { buildFailureGraph, renderFailureGraph } from "./failure-graph";

describe("buildFailureGraph", () => {
  test("aggregates recurring failures by file/symbol and ranks risk", () => {
    const report = buildFailureGraph([
      {
        file: "src/auth/token.ts",
        symbol: "verify",
        failureClass: "type_error",
        resolved: false,
        survivingMutants: 2,
        ts: "2026-12-18T01:00:00Z",
      },
      {
        file: "src/auth/token.ts",
        symbol: "verify",
        failureClass: "type_error",
        resolved: false,
        survivingMutants: 1,
        ts: "2026-12-18T02:00:00Z",
      },
      {
        file: "src/auth/token.ts",
        symbol: "verify",
        failureClass: "timeout",
        resolved: true,
        ts: "2026-12-18T03:00:00Z",
      },
      {
        file: "src/ui/card.ts",
        failureClass: "lint_error",
        resolved: true,
      },
    ]);

    expect(report.nodes).toHaveLength(2);
    expect(report.nodes[0]?.key).toBe("src/auth/token.ts#verify");
    expect(report.nodes[0]?.occurrences).toBe(3);
    expect(report.nodes[0]?.survivingMutants).toBe(3);
    expect(report.nodes[0]?.riskScore).toBeGreaterThan(report.nodes[1]?.riskScore ?? 0);
    expect(report.skillCandidates).toHaveLength(1);
    expect(report.skillCandidates[0]?.dominantFailureClass).toBe("type_error");
    expect(report.skillCandidates[0]?.suggestedSkillName).toContain("fix-type-error");
    expect(renderFailureGraph(report)).toContain("Skill compilation candidates:");
  });

  test("handles empty input gracefully", () => {
    const report = buildFailureGraph([]);
    expect(report.nodes).toEqual([]);
    expect(report.skillCandidates).toEqual([]);
    expect(renderFailureGraph(report)).toContain("No file-attributed failure nodes");
  });
});
