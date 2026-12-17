import { describe, expect, test } from "bun:test";
import {
  analyzeComplexity,
  analyzeEffort,
  analyzeIssue,
  analyzeRisk,
  analyzeType,
  prioritizeIssues,
  recommendTeamHeuristic,
  suggestLabels,
  summarizeTriageReport,
} from "./triage";
import { parseTriageArgs } from "./triage-render";

describe("triage domain", () => {
  test("classifies issue type, complexity, risk, effort, and labels", () => {
    expect(analyzeType("Fix the security vulnerability in login")).toBe("security");
    expect(analyzeType("Bug in the crash handler causing errors")).toBe("bug");
    expect(analyzeType("Add new payment integration")).toBe("feature");
    expect(analyzeComplexity("Fix a typo")).toBe("trivial");
    expect(analyzeRisk("Security vulnerability with critical exploit")).toBe("high");
    expect(analyzeEffort("trivial", "low")).toBe("xs");
    const labels = suggestLabels("bug", "simple", "high", "m");
    expect(labels).toContain("type:bug");
    expect(labels).toContain("risk:high");
    expect(labels).toContain("priority:high");
  });

  test("prioritizes issues, recommends teams, and summarizes reports", () => {
    const ranked = prioritizeIssues([
      { number: "1", title: "Fix typo", body: "", labels: [] },
      { number: "2", title: "Security vulnerability in prod", body: "exploit", labels: ["urgent"] },
    ]);
    expect(ranked[0]?.number).toBe("2");
    expect(recommendTeamHeuristic("trivial", "low").pipeline_template).toBe("fast");
    expect(recommendTeamHeuristic("epic", "critical").pipeline_template).toBe("full");
    const report = summarizeTriageReport([
      {
        number: "1",
        title: "x",
        body: "",
        labels: ["type:bug", "complexity:simple", "priority:high"],
      },
    ]);
    expect(report.byType.bug).toBe(1);
    expect(report.byPriority.high).toBe(1);
  });

  test("parses triage CLI arguments including global --ai and offline --text", () => {
    const a = parseTriageArgs(["--ai", "analyze", "42"]);
    expect(a.ok && a.value.kind === "analyze" && a.value.useAi && a.value.issue === "42").toBe(
      true,
    );
    const t = parseTriageArgs(["analyze", "--text", "Fix security bug"]);
    expect(t.ok && t.value.kind === "analyze" && t.value.text === "Fix security bug").toBe(true);
    expect(parseTriageArgs(["bogus"]).ok).toBe(false);
    const analysis = analyzeIssue({ number: "9", title: "Slow memory leak", body: "", labels: [] });
    expect(analysis.type).toBe("performance");
  });
});
