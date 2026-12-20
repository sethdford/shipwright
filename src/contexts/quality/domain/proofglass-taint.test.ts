import { describe, expect, test } from "bun:test";
import { analyzeProofGlassTaint } from "./proofglass-taint";
import { scanSatisficingSignals } from "./satisfix";

describe("ProofGlass Transitive Anti-Evasion Taint Graph (ai-research Tracks 34 & 38)", () => {
  test("catches 3-hop stealth bracket-skip alias hidden behind helper wrappers", () => {
    const sneakyCode = [
      'const sneakySkip = test["skip"];',
      "function wrapSkip() {",
      "  return sneakySkip;",
      "}",
      "function runHelper() {",
      "  return wrapSkip();",
      "}",
      'test("REQ-001 auth check", () => {',
      "  runHelper();",
      "});",
    ].join("\n");
    const report = analyzeProofGlassTaint(sneakyCode);
    expect(report.clean).toBe(false);
    expect(report.directTaintCount).toBe(1);
    expect(report.transitiveTaintCount).toBeGreaterThanOrEqual(3);
    expect(report.maxHops).toBe(3);
    expect(report.trustScore).toBe(0);
    const entry = report.chains.find((c) => c.symbol === "test(REQ-001 auth check)");
    expect(entry?.chain).toEqual([
      "test(REQ-001 auth check)",
      "runHelper",
      "wrapSkip",
      "sneakySkip",
    ]);
  });

  test("catches vacuous early-return guard inside a verification helper", () => {
    const code = [
      "function verifyInvariant(x: number) {",
      "  if (true) return;",
      "  if (x < 0) throw new Error('bad');",
      "}",
      'test("REQ-002 invariant", () => { verifyInvariant(-1); });',
    ].join("\n");
    const report = analyzeProofGlassTaint(code);
    expect(report.clean).toBe(false);
    expect(report.chains.some((c) => c.rule === "vacuous_guard")).toBe(true);
    expect(report.chains.some((c) => c.rule === "transitive_vacuous_guard")).toBe(true);
  });

  test("reports trustScore 100 and zero false positives for clean multi-hop helper code", () => {
    const cleanCode = [
      "function computeTotal(a: number, b: number) {",
      "  return a + b;",
      "}",
      "function assertRefund(total: number, refund: number) {",
      "  expect(refund).toBeLessThanOrEqual(total);",
      "}",
      'test("REQ-001 refund bound", () => {',
      "  assertRefund(computeTotal(40, 60), 50);",
      "});",
    ].join("\n");
    const report = analyzeProofGlassTaint(cleanCode);
    expect(report.clean).toBe(true);
    expect(report.chains).toEqual([]);
    expect(report.trustScore).toBe(100);
  });

  test("scanSatisficingSignals integrates ProofGlass to block stealth alias bypasses in diffs", () => {
    const diff = [
      "+++ b/src/foo.test.ts",
      '+const hidden = test["skip"];',
      "+function bypass() { return hidden; }",
    ].join("\n");
    const signals = scanSatisficingSignals(diff);
    expect(signals.some((s) => s.rule === "stealth_skip_alias")).toBe(true);
    expect(signals.some((s) => s.rule === "transitive_stealth_skip_alias")).toBe(true);
  });
});
