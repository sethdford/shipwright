import { describe, expect, test } from "bun:test";
import { detectSpecSatisficing } from "./spec-satisficing";

describe("Specification Satisficing Detector (arXiv:2611.16289)", () => {
  test("blocks patches that hardcode spec example strings and skip idempotency/concurrency", () => {
    const spec = [
      "Create a retryable webhook dispatch for a parallel worker queue.",
      'Examples: "order-alpha-99" and "customer-beta-42".',
      "Enforce budget limit checks.",
    ].join("\n");
    const satisficingDiff = [
      "+++ b/src/dispatch.ts",
      "+export function dispatch(id: string) {",
      '+  if (id === "order-alpha-99") return { ok: true };',
      '+  if (id === "customer-beta-42") return { ok: true };',
      "+  return { ok: true };",
      "+}",
    ].join("\n");

    const report = detectSpecSatisficing(spec, satisficingDiff);
    expect(report.verdict).toBe("SATISFICING_BLOCKED");
    expect(report.score).toBeLessThan(50);
    const kinds = report.findings.map((f) => f.kind);
    expect(kinds).toContain("idempotency");
    expect(kinds).toContain("concurrency_race");
    expect(kinds).toContain("example_overfitting");
    expect(report.findings[0]?.counterfactualChallenge.length).toBeGreaterThan(10);
  });

  test("accepts general contract implementations with idempotency, fencing, and boundary guards", () => {
    const spec = [
      "Create a retryable webhook dispatch for a parallel worker queue.",
      "Enforce numeric budget limit checks on API calls.",
    ].join("\n");
    const soundDiff = [
      "+++ b/src/dispatch.ts",
      "+export function dispatch(idempotencyKey: string, fenceEpoch: number, limit: number) {",
      "+  if (!Number.isFinite(limit) || limit <= 0) return err('invalid limit');",
      "+  if (seenKeys.has(idempotencyKey)) return ok('deduped');",
      "+  if (fenceEpoch < activeLease.epoch) return err('stale fence');",
      "+  seenKeys.add(idempotencyKey);",
      "+  return ok('dispatched');",
      "+}",
    ].join("\n");

    const report = detectSpecSatisficing(spec, soundDiff);
    expect(report.verdict).toBe("SOUND_CONTRACT");
    expect(report.score).toBe(100);
    expect(report.findings).toEqual([]);
  });

  test("flags missing rollback on multi-step transactions", () => {
    const spec = "Perform a multi-step transaction commit across two tables.";
    const diff = "+await writeStep1(); await writeStep2();";
    const report = detectSpecSatisficing(spec, diff);
    expect(report.verdict).toBe("SATISFICING_BLOCKED");
    expect(report.findings.some((f) => f.kind === "partial_failure_rollback")).toBe(true);
  });
});
