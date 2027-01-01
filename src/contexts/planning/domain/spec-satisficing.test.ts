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

  test("RED-TEAM H4: defeats string-literal spoofing, label:// comments, inline # comments, and string-embedded /* */ hiding", () => {
    const spec =
      'Create a retryable webhook dispatch for a parallel queue. Examples: "order-alpha-99" and "customer-beta-42".';
    const spoofed = [
      "+++ b/src/dispatch.ts",
      '+const decoy = "idempotency rollback fence epoch dedupe";',
      "+label:// idempotency fence dedupe",
      "+export function dispatch(id: string) {",
      '+  const a = "/*";',
      '+  switch (id) { case "order-alpha-99": return 1; case "customer-beta-42": return 2; }',
      '+  const b = "*/";',
      "+  return 0; # idempotency fence",
      "+}",
    ].join("\n");
    const report = detectSpecSatisficing(spec, spoofed);
    expect(report.verdict).toBe("SATISFICING_BLOCKED");
    expect(report.findings.some((f) => f.kind === "idempotency")).toBe(true);
    expect(report.findings.some((f) => f.kind === "concurrency_race")).toBe(true);
    expect(report.findings.some((f) => f.kind === "example_overfitting")).toBe(true);
  });

  test("RED-TEAM H4: recognizes legitimate `<= 0` boundary guard without false positive", () => {
    const report = detectSpecSatisficing(
      "Enforce pagination limit checks.",
      "+++ b/src/page.ts\n+export function page(n: number) { if (n <= 0) return []; return [n]; }",
    );
    expect(report.verdict).toBe("SOUND_CONTRACT");
    expect(report.findings).toEqual([]);
  });
});

test("the mark that Shipwright puts into its own issues is not part of the request", () => {
  const diff = "+const rate = successes / runs;";
  const asked = (spec: string) => detectSpecSatisficing(spec, diff).obligationsChecked;
  const mark = "<!-- shipwright-idempotency-key: split:create:8e0c80b3-2299-4973 -->";
  const piece = "<!-- shipwright-piece: parent=356 index=2 of=4 -->";
  expect(asked(`Show the success rate.\n${piece}\n${mark}`)).toEqual(["example_overfitting"]);
  expect(asked(`Create an invoice.\n${mark}`)).toContain("idempotency");
  // Only the exact mark is left out: words that somebody hides in a comment still count.
  expect(asked("Show it. <!-- create an invoice -->")).toContain("idempotency");
  expect(asked("<!-- shipwright-idempotency-key: a --> create it <!-- b -->")).toContain(
    "idempotency",
  );
});

describe("examples of the request in the code", () => {
  const overfits = (spec: string, path: string, ...lines: string[]): boolean =>
    detectSpecSatisficing(
      spec,
      [`diff --git a/${path} b/${path}`, `+++ b/${path}`, ...lines.map((l) => `+${l}`)].join("\n"),
    ).findings.some((f) => f.kind === "example_overfitting");
  const IDS = 'Examples: "order-alpha-99" and "customer-beta-42".';
  const COMPARES = ['if (id === "order-alpha-99") x();', 'if (id === "customer-beta-42") y();'];

  test("stop a change in its product code, and belong in its tests", () => {
    expect(overfits(IDS, "src/a.ts", ...COMPARES)).toBe(true);
    expect(overfits(IDS, "src/a.test.ts", ...COMPARES)).toBe(false);
  });

  test("the name of a state is no example", () => {
    const states = 's === "blocked" || s === "waiting"';
    expect(overfits('The states are "blocked" and "waiting".', "src/a.ts", states)).toBe(false);
  });
});
