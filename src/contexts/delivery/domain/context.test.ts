import { describe, expect, test } from "bun:test";
import {
  extractCodebasePatterns,
  extractFileHotspots,
  extractGoalKeywords,
  extractMemoryEntries,
  parseContextArgs,
  renderContextBundle,
  sanitizeUntrustedText,
  wrapUntrustedBlock,
} from "./context";
import { renderContextHelp, renderStageGuidance } from "./context-guidance";

describe("context domain", () => {
  test("parses subcommands and gather options", () => {
    expect(parseContextArgs([])).toEqual({ ok: true, subcommand: "help" });
    expect(parseContextArgs(["--help"])).toEqual({ ok: true, subcommand: "help" });
    expect(parseContextArgs(["show"])).toEqual({ ok: true, subcommand: "show" });
    expect(parseContextArgs(["clear"])).toEqual({ ok: true, subcommand: "clear" });
    expect(parseContextArgs(["gather", "--goal", "Add OAuth", "--stage", "plan"])).toEqual({
      ok: true,
      subcommand: "gather",
      goal: "Add OAuth",
      issue: "",
      stage: "plan",
    });
    expect(parseContextArgs(["gather"])).toEqual({
      ok: false,
      error: "Must provide --goal or --issue",
    });
    expect(parseContextArgs(["gather", "--unknown"])).toEqual({
      ok: false,
      error: "Unknown option: --unknown",
    });
    expect(parseContextArgs(["bogus"])).toEqual({ ok: false, error: "Unknown command: bogus" });
  });

  test("sanitizes and wraps untrusted text", () => {
    const clean = sanitizeUntrustedText("hello <!-- secret -->\u200Bworld");
    expect(clean).toBe("hello world");
    const wrapped = wrapUntrustedBlock("pipeline goal", "Add OAuth", "abc123");
    expect(wrapped).toContain("======== BEGIN abc123");
    expect(wrapped).toContain("======== END abc123");
  });

  test("extracts patterns, hotspots, memory, keywords, and guidance", () => {
    const md =
      "## Shell Standards\n- strict\n### Common Pitfalls\n- grep -c under pipefail\n## Next\n";
    expect(extractCodebasePatterns(md)).toContain("grep -c under pipefail");
    expect(extractCodebasePatterns(null)).toContain("No docs/reference/legacy-guide.md found");
    expect(
      extractFileHotspots(
        JSON.stringify({
          entries: [{ result: { results: [{ file: "a.ts", relevance: 90, summary: "core" }] } }],
        }),
      ),
    ).toContain("a.ts: 90%");
    expect(
      extractMemoryEntries({
        hasDir: true,
        failuresJson: JSON.stringify({ failures: [{ category: "test", summary: "flake" }] }),
        patternsJson: JSON.stringify({ auth: "oauth2" }),
        decisionsJson: JSON.stringify({ decisions: [{ decision: "Bun", rationale: "fast" }] }),
      }),
    ).toContain("Failure Patterns");
    expect(extractGoalKeywords("Add OAuth support")).toEqual(["add", "oauth", "support"]);
    expect(renderStageGuidance("plan")).toContain("Plan Stage Guidance");
    expect(renderStageGuidance("build")).toContain("Build Stage Guidance");
    expect(renderStageGuidance("unknown_stage")).toContain("No specific guidance");
    expect(renderContextHelp("4.1.0")).toContain("COMMANDS");
    expect(
      renderContextBundle({
        generatedIso: "2026-01-01T00:00:00Z",
        stage: "plan",
        goal: "Add OAuth",
        boundaryMarker: "m1",
        codebasePatterns: "p",
        fileHotspots: "h",
        recentPrs: "r",
        memoryEntries: "m",
        filePreviews: "f",
        architectureDecisions: "a",
      }),
    ).toContain("# Pipeline Context Bundle");
  });
});
