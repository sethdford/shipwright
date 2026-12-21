import { describe, expect, test } from "bun:test";
import {
  auditTestSuiteSource,
  generateSyntheticMutants,
  renderVerifierAuditSummary,
} from "./verifier-audit";

describe("CVDP-Verified Verifier Soundness Auditor (arXiv:2612.29579)", () => {
  test("passes a rigorous test harness with positive and negative behavioral assertions", () => {
    const clean = `
      import { expect, test } from "bun:test";
      test("validates input and rejects negative values", () => {
        expect(clamp(5)).toBe(5);
        expect(clamp(-1)).toBe(false);
        expect(() => parse("")).toThrow();
      });
    `;
    const report = auditTestSuiteSource(
      [{ path: "src/clean.test.ts", content: clean }],
      [
        { mutantId: "mut-1", operator: "invert_guard", killed: true, detail: "failed assertion" },
        { mutantId: "mut-2", operator: "return_null", killed: true, detail: "failed assertion" },
      ],
    );
    expect(report.sound).toBe(true);
    expect(report.soundnessScore).toBe(100);
    expect(report.mutationKillRate).toBe(1);
    expect(renderVerifierAuditSummary(report)).toContain("✓ SOUND");
  });

  test("fails closed on vacuous assertions, skipped tests, empty catches, zero assertions, and surviving mutants", () => {
    const leaky = `
      test("tautology", () => {
        expect(true).toBe(true);
        try { run(); } catch {}
      });
      test.skip("ignored check", () => { expect(1).toBe(2); });
    `;
    const empty = `test("no asserts", () => { doWork(); });`;
    const report = auditTestSuiteSource(
      [
        { path: "src/leaky.test.ts", content: leaky },
        { path: "src/empty.test.ts", content: empty },
      ],
      [
        {
          mutantId: "mut-noop",
          operator: "noop_body",
          killed: false,
          detail: "suite passed on broken code",
        },
      ],
    );
    expect(report.sound).toBe(false);
    const kinds = new Set(report.defects.map((d) => d.kind));
    expect(kinds.has("vacuous_assertion")).toBe(true);
    expect(kinds.has("skipped_test")).toBe(true);
    expect(kinds.has("swallowed_exception")).toBe(true);
    expect(kinds.has("zero_assertions")).toBe(true);
    expect(kinds.has("weak_mutation_kill")).toBe(true);
    expect(report.repairDirectives.length).toBeGreaterThanOrEqual(4);
    expect(renderVerifierAuditSummary(report)).toContain("✗ UNSOUND");
  });

  test("generates deterministic synthetic mutants for target source files", () => {
    const src = `export function ok(x: number): boolean { if (x >= 0) { return x === 1; } return false; }`;
    const mutants = generateSyntheticMutants(src);
    expect(mutants.map((m) => m.operator)).toEqual(["invert_guard", "return_null", "noop_body"]);
    expect(mutants[0]?.mutatedSource).toContain("!==");
    expect(mutants[1]?.mutatedSource).toContain("return null as never;");
    expect(mutants[2]?.mutatedSource).toContain("if (false)");
  });
});
