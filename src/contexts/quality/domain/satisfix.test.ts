import { describe, expect, it } from "bun:test";
import { evaluateSatisfix, scanSatisficingSignals } from "./satisfix";

describe("evaluateSatisfix (v7.0 Pillar 2)", () => {
  it("passes COMPLETE when 100% of REQ-NNN atoms have passing bindings and clean diff", () => {
    const res = evaluateSatisfix(
      ["REQ-001", "REQ-002"],
      [
        { reqId: "REQ-001", kind: "z3_proof", artifact: "proof.smt2", passed: true },
        { reqId: "REQ-002", kind: "locked_test", artifact: "auth.test.ts", passed: true },
      ],
      "+export function validateToken(t: string) { return t.length >= 32; }\n",
    );
    expect(res.passed).toBe(true);
    expect(res.verdict).toBe("COMPLETE");
    expect(res.coveragePct).toBe(100);
  });

  it("blocks INCOMPLETE when any requirement is silently dropped or failed", () => {
    const res = evaluateSatisfix(
      ["REQ-001", "REQ-002", "REQ-003"],
      [
        { reqId: "REQ-001", kind: "z3_proof", artifact: "p.smt2", passed: true },
        { reqId: "REQ-002", kind: "locked_test", artifact: "a.test.ts", passed: false },
      ],
    );
    expect(res.passed).toBe(false);
    expect(res.verdict).toBe("INCOMPLETE");
    expect(res.unboundReqIds).toEqual(["REQ-003"]);
    expect(res.failedReqIds).toEqual(["REQ-002"]);
  });

  it("detects satisficing shortcuts (skipped tests, tautological assertions, stubs) in diffs", () => {
    const diff = [
      "+++ b/src/foo.test.ts",
      "@@ -1,2 +1,4 @@",
      "+it.skip('hard edge case', () => {});",
      "+expect(true).toBe(true);",
      "+// TODO: handle overflow later",
    ].join("\n");
    const signals = scanSatisficingSignals(diff);
    expect(signals.map((s) => s.rule)).toEqual([
      "skipped_test",
      "tautological_assert",
      "placeholder_stub",
    ]);
    const res = evaluateSatisfix(
      ["REQ-001"],
      [{ reqId: "REQ-001", kind: "locked_test", artifact: "foo.test.ts", passed: true }],
      diff,
    );
    expect(res.passed).toBe(false);
    expect(res.verdict).toBe("SATISFICING_DETECTED");
  });
});
