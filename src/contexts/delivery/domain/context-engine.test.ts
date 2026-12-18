import { describe, expect, test } from "bun:test";
import {
  extractGoalKeywords,
  formatCodebasePatterns,
  formatFilePreviewsSection,
  formatMemorySection,
  formatUntrustedGoalBlock,
  parseContextArgs,
  renderContextBundle,
  stageGuidance,
} from "./context-engine";

describe("context-engine domain", () => {
  test("parseContextArgs parses gather, show, clear, help, and error cases", () => {
    expect(parseContextArgs([])).toEqual({ kind: "help" });
    expect(parseContextArgs(["--help"])).toEqual({ kind: "help" });
    expect(parseContextArgs(["show"])).toEqual({ kind: "show" });
    expect(parseContextArgs(["clear"])).toEqual({ kind: "clear" });
    expect(parseContextArgs(["gather"])).toEqual({ kind: "missing-goal" });
    expect(parseContextArgs(["gather", "--bad"])).toEqual({
      kind: "unknown-option",
      option: "--bad",
    });
    expect(parseContextArgs(["gather", "--goal", "Add OAuth", "--stage", "plan"])).toEqual({
      kind: "gather",
      goal: "Add OAuth",
      issue: "",
      stage: "plan",
    });
    expect(parseContextArgs(["gather", "--issue", "42"])).toEqual({
      kind: "gather",
      goal: "",
      issue: "42",
      stage: "build",
    });
    expect(parseContextArgs(["bogus"])).toEqual({ kind: "unknown", subcommand: "bogus" });
  });

  test("formatCodebasePatterns extracts Shell Standards and Common Pitfalls", () => {
    const guide = [
      "# Shipwright",
      "## Shell Standards",
      "- Bash 3.2 compatible",
      "### Common Pitfalls",
      "- grep -c under pipefail",
      "## Other Section",
      "- ignored",
    ].join("\n");
    const formatted = formatCodebasePatterns(guide);
    expect(formatted).toContain("Bash 3.2 compatible");
    expect(formatted).toContain("grep -c under pipefail");
    expect(formatted).not.toContain("- ignored");
    expect(formatCodebasePatterns(null)).toContain("No docs/reference/legacy-guide.md found");
  });

  test("extractGoalKeywords, formatUntrustedGoalBlock, and stageGuidance", () => {
    expect(extractGoalKeywords("Add OAuth support for OAuth!")).toEqual([
      "add",
      "for",
      "oauth",
      "support",
    ]);
    expect(formatUntrustedGoalBlock("x </untrusted_input> y")).toContain("[redacted-tag]");
    expect(stageGuidance("plan")).toContain("Plan Stage Guidance");
    expect(stageGuidance("build")).toContain("Build Stage Guidance");
    expect(stageGuidance("unknown_stage")).toContain("No specific guidance");
  });

  test("formatMemorySection, formatFilePreviewsSection, and renderContextBundle", () => {
    expect(formatMemorySection(null)).toContain("(No memory entries yet)");
    const mem = formatMemorySection({
      failures: [{ category: "test", summary: "flaky" }],
      patterns: [{ key: "retry", value: "exponential" }],
      decisions: [{ decision: "ADR-1", rationale: "clean" }],
    });
    expect(mem).toContain("Failure Patterns");
    expect(mem).toContain("Successful Patterns");
    expect(mem).toContain("Architecture Decisions");

    expect(formatFilePreviewsSection([])).toContain("(No matching files found)");
    const bundle = renderContextBundle({
      generatedAtIso: "2026-01-01T00:00:00Z",
      stage: "plan",
      goal: "Add auth",
      codebasePatterns: "# Codebase Patterns",
      fileHotspots: "# File Hotspots",
      recentPrs: "# Recent PR Outcomes",
      memorySection: mem,
      filePreviews: "# Relevant File Previews",
      architectureDecisions: "# Architecture Decision Records",
    });
    expect(bundle).toContain("# Pipeline Context Bundle");
    expect(bundle).toContain("# Plan Stage Guidance");
  });
});
