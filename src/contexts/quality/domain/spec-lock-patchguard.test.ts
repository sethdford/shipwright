import { describe, expect, test } from "bun:test";
import { compilePatchGuardObligations, PATCHGUARD_CVE_RULES } from "./patch-guard";
import { auditSpecLock, buildPreconditionSatCheck } from "./spec-lock";

describe("SpecGuard Anti-Vacuity & Contract Spec-Locking", () => {
  test("extracts precondition satisfiability SMT check stripping negated postcondition", () => {
    const smt = [
      "(set-logic QF_LIA)",
      "(declare-const x Int)",
      "(assert (< x x))",
      "(assert (not (>= x 0)))",
      "(check-sat)",
      "(get-model)",
    ].join("\n");
    const satCheck = buildPreconditionSatCheck(smt);
    expect(satCheck).toContain("(assert (< x x))");
    expect(satCheck).not.toContain("(assert (not (>= x 0)))");
    expect(satCheck).not.toContain("(get-model)");
  });

  test("auditSpecLock catches contract weakening, deletion, rename escape, strengthened requires, and vacuity", () => {
    const base = `
/** @ensures result >= 10 */
export function fee(x: number): number { return Math.max(10, x); }
`;
    expect(auditSpecLock(base, base).locked).toBe(true);

    const weakened = `
/** @ensures result >= 0 */
export function fee(x: number): number { return Math.max(0, x); }
`;
    const rWeak = auditSpecLock(base, weakened);
    expect(rWeak.locked).toBe(false);
    expect(rWeak.violations[0]?.kind).toBe("ensures-weakened");

    const renamed = `export function feeV2(x: number): number { return x; }`;
    expect(auditSpecLock(base, renamed).violations[0]?.kind).toBe("function-renamed-escape");

    const strengthenedReq = `
/** @requires x > 100
 * @ensures result >= 10 */
export function fee(x: number): number { return x; }
`;
    expect(auditSpecLock(base, strengthenedReq).violations[0]?.kind).toBe("requires-strengthened");

    const vacuous = `
/** @requires x < x
 * @ensures result >= 10 */
export function fee(x: number): number { return x; }
`;
    expect(
      auditSpecLock(base, vacuous).violations.some(
        (v) => v.kind === "vacuous-or-tautology-contract",
      ),
    ).toBe(true);
  });
});

describe("PatchGuard-Lean 10-CVE Symbolic Compiler", () => {
  test("ships all 10 CVE security-invariant templates", () => {
    expect(PATCHGUARD_CVE_RULES).toHaveLength(10);
  });

  test("distinguishes vulnerable, shallow bypass, and root-cause proved patches", () => {
    const vuln = `export function insideSandbox(p: string, root: string) { return true; }`;
    expect(compilePatchGuardObligations(vuln)[0]?.expectedKind).toBe("vulnerable");

    const shallow = `export function insideSandbox(p: string, root: string) { return p.startsWith(root); }`;
    expect(compilePatchGuardObligations(shallow)[0]?.expectedKind).toBe("shallow_bypass");

    const safe = `export function insideSandbox(p: string, root: string) { return p.startsWith(root + "/"); }`;
    expect(compilePatchGuardObligations(safe)[0]?.expectedKind).toBe("proved_safe");
  });
});
