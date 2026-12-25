import { describe, expect, test } from "bun:test";
import type { AssessedIssue } from "./assessed-issue";
import {
  prioritizeIssues,
  recommendTeam,
  suggestLabels,
  summarizeTriageReport,
  triageIssue,
  triageType,
} from "./triage";
import { parseTriageArgs } from "./triage-render";

const assessed = (over: Partial<AssessedIssue> = {}): AssessedIssue => ({
  kind: "unknown",
  points: 3,
  word: "simple",
  effort: "s",
  files: 0,
  risk: { level: "low", factors: [] },
  route: { template: "cost-aware", model: "sonnet" },
  ...over,
});
const issue = (number: string, title: string, labels: readonly string[] = []) => ({
  number,
  title,
  body: "",
  labels,
});

describe("triage domain", () => {
  test("takes the kind from a label or the title first, then from the words", () => {
    expect(triageType("docs", "Fix the crash")).toBe("docs");
    expect(triageType("feature", "Fix the crash")).toBe("feature");
    expect(triageType("unknown", "Fix the security vulnerability in login")).toBe("security");
    expect(triageType("unknown", "The crash handler")).toBe("bug");
    expect(triageType("unknown", "Add new payment integration")).toBe("feature");
    expect(triageType("unknown", "Slow memory leak")).toBe("performance");
  });

  test("a security hole that is labelled a bug is a security issue", () => {
    expect(triageType("bug", "Exploit in login")).toBe("security");
    expect(triageType("docs", "Security guide")).toBe("docs");
  });

  test("the word issue does not make every issue a bug", () => {
    expect(triageType("unknown", "Add a page for each issue")).toBe("feature");
  });

  test("passes on the size and the risk that it was given", () => {
    const risky = assessed({ risk: { level: "high", factors: [] } });
    const analysis = triageIssue(issue("9", "Broken login"), risky);
    expect(analysis).toMatchObject({ type: "bug", complexity: "simple", effort: "s" });
    expect(analysis.suggested_labels).toEqual(suggestLabels("bug", "simple", "high", "s"));
    expect(analysis.suggested_labels).toContain("priority:high");
  });

  test("prioritizes issues, recommends teams, and summarizes reports", () => {
    const critical = assessed({ risk: { level: "critical", factors: [] } });
    const ranked = prioritizeIssues([
      triageIssue(issue("1", "Fix typo"), assessed()),
      triageIssue(issue("2", "Security vulnerability", ["urgent"]), critical),
    ]);
    expect(ranked[0]?.number).toBe("2");
    expect(recommendTeam(assessed())).toMatchObject({
      pipeline_template: "cost-aware",
      model: "sonnet",
      agents: 2,
    });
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
  });
});
