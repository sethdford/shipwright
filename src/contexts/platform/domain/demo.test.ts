import { describe, expect, it } from "bun:test";
import { buildDemoReport, parseDemoArgs, renderDemoReport } from "./demo";

describe("demo domain", () => {
  it("parses --json and --help flags", () => {
    expect(parseDemoArgs(["--json"])).toEqual({ json: true, help: false });
    expect(parseDemoArgs(["--help"])).toEqual({ json: false, help: true });
  });

  it("summarizes and renders stage outcomes", () => {
    const report = buildDemoReport([
      { id: "z3", title: "Z3 Formal Prover", passed: true, durationMs: 42, detail: "5/5 proved" },
      { id: "bft", title: "BFT-SpecGuard", passed: true, durationMs: 12, detail: "vetoed" },
    ]);
    expect(report.passed).toBe(true);
    expect(report.passedCount).toBe(2);
    expect(report.totalDurationMs).toBe(54);
    const rendered = renderDemoReport(report);
    expect(rendered).toContain("ALL PROOFS VERIFIED");
    expect(rendered).toContain("5/5 proved");
  });
});
