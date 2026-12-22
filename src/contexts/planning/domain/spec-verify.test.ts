import { describe, expect, test } from "bun:test";
import { parseSpecCheckArgs, verifySpec } from "./spec-verify";
import { renderSpecReport } from "./spec-verify-render";

describe("spec-verify domain", () => {
  test("parses CLI arguments", () => {
    expect(
      parseSpecCheckArgs(["--file", "spec.md", "--min-score", "80", "--strict", "--json"]),
    ).toEqual({
      file: "spec.md",
      text: null,
      minScore: 80,
      strict: true,
      json: true,
      help: false,
    });
  });

  test("marks a crisp, testable specification with acceptance criteria and error handling as ready", () => {
    const spec = [
      "## Scope",
      "Update `src/adapters/auth/token.ts` to validate bearer tokens.",
      "## Acceptance Criteria",
      "- [ ] Valid tokens return HTTP 200 within 20ms.",
      "- [ ] Expired or invalid tokens must reject with HTTP 401.",
      "- [ ] Missing Authorization header returns 401 with structured JSON error.",
    ].join("\n");
    const report = verifySpec(spec, 70);
    expect(report.verdict).toBe("ready");
    expect(report.readinessScore).toBeGreaterThanOrEqual(85);
    expect(report.metrics.contradictions).toBe(0);
    expect(renderSpecReport(report)).toContain("READY");
  });

  test("catches logical and numeric contradictions before build tokens are spent", () => {
    const badSpec = [
      "The endpoint in `src/api/sync.ts` must be strictly read-only and zero-downtime.",
      "On every request it must write audit rows to the database and requires restart with timeout 5s.",
      "Configure request timeout 30s on port 3000 (or port 8080).",
    ].join("\n");
    const report = verifySpec(badSpec);
    expect(report.verdict).toBe("contradictory");
    expect(report.metrics.contradictions).toBeGreaterThanOrEqual(4);
    expect(report.clarifyingQuestions.length).toBeGreaterThanOrEqual(2);
  });

  test("flags vague/untestable requirements and missing acceptance criteria", () => {
    const vague = "Make the dashboard fast and handle errors gracefully, etc. TBD.";
    const report = verifySpec(vague, 70);
    expect(report.verdict).toBe("needs_clarification");
    expect(report.metrics.ambiguities).toBeGreaterThanOrEqual(3);
    expect(report.findings.some((f) => f.kind === "missing_criteria")).toBe(true);
  });
});
