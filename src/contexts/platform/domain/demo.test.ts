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
    expect(rendered).toContain("ALL CHECKS PASSED");
    expect(rendered).toContain("5/5 proved");
  });

  it("a check without its program is not a failure, and not a pass either", () => {
    const ran = { id: "a", title: "A", passed: true, durationMs: 1, detail: "ok" };
    const not = { ...ran, id: "b", passed: false, missing: "Lean 4", detail: "not run" };
    const some = buildDemoReport([ran, not]);
    expect(some).toMatchObject({ passed: true, passedCount: 1, notRunCount: 1 });
    expect(renderDemoReport(some)).toContain("EVERY CHECK THAT RAN PASSED, 1 NOT RUN (1/2");
    expect(renderDemoReport(some)).toContain("– [b]");
    expect(buildDemoReport([not]).passed).toBe(false);
    expect(buildDemoReport([ran, not, { ...ran, passed: false }]).passed).toBe(false);
  });
});
