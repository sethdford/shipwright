import { describe, expect, test } from "bun:test";
import { detectSpecSatisficing, stripCodeComments } from "./spec-satisficing";

describe("Specification Satisficing Detector — Adversarial Hardening (arXiv:2611.16289)", () => {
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
  });

  test("ADVERSARIAL: comment-spoofing (`// idempotency rollback fence`) CANNOT bypass detector", () => {
    const spec = "Create a retryable multi-step transaction for a parallel worker lease.";
    const spoofedDiff = [
      "+++ b/src/fake.ts",
      "+// idempotency dedupe rollback transaction fence epoch atomic",
      "+/* compensat mutex compareAndSwap alreadyExists */",
      "+export function run(x: string) { return x; }",
    ].join("\n");
    expect(stripCodeComments("// idempotency\nconst a = 1;")).not.toContain("idempotency");
    const report = detectSpecSatisficing(spec, spoofedDiff);
    expect(report.verdict).toBe("SATISFICING_BLOCKED");
    const kinds = report.findings.map((f) => f.kind);
    expect(kinds).toContain("idempotency");
    expect(kinds).toContain("partial_failure_rollback");
    expect(kinds).toContain("concurrency_race");
  });

  test("ADVERSARIAL: catches hardcoded numeric magic-example overfitting and missing unicode guards", () => {
    const spec = "Sanitize unicode filenames. Examples: 42719 -> ok, 98321 -> ok.";
    const overfitDiff = [
      "+++ b/src/slug.ts",
      "+export function check(id: number, s: string) {",
      "+  if (id === 42719) return s;",
      "+  if (id === 98321) return s;",
      "+  return s;",
      "+}",
    ].join("\n");
    const report = detectSpecSatisficing(spec, overfitDiff);
    expect(report.verdict).toBe("SATISFICING_BLOCKED");
    expect(report.findings.some((f) => f.kind === "example_overfitting")).toBe(true);
    expect(report.findings.some((f) => f.kind === "unicode_encoding")).toBe(true);
  });

  test("accepts general contract implementations with real executable guards", () => {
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
});
