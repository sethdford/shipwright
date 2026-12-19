import { describe, expect, test } from "bun:test";
import { evaluateProgressiveCanary, normalizeCanaryStage } from "./progressive-canary";

describe("progressive-canary domain (v7.0 Pillar 6)", () => {
  test("advances healthy canary stages 1 -> 10 -> 50 -> 100 -> complete", () => {
    const s1 = evaluateProgressiveCanary({
      stage: 1,
      errorRatePct: 0.2,
      p99LatencyMs: 85,
      sampleCount: 300,
    });
    expect(s1.action).toBe("advance");
    expect(s1.nextStage).toBe(10);

    const s10 = evaluateProgressiveCanary({
      stage: 10,
      errorRatePct: 0.3,
      p99LatencyMs: 95,
      sampleCount: 500,
    });
    expect(s10.action).toBe("advance");
    expect(s10.nextStage).toBe(50);

    const s100 = evaluateProgressiveCanary({
      stage: 100,
      errorRatePct: 0.1,
      p99LatencyMs: 80,
      sampleCount: 1000,
    });
    expect(s100.action).toBe("complete");
    expect(normalizeCanaryStage(25)).toBe(10);
  });

  test("holds when sample count is below minimum threshold", () => {
    const res = evaluateProgressiveCanary({
      stage: 1,
      errorRatePct: 0,
      p99LatencyMs: 50,
      sampleCount: 20,
      minSamples: 100,
    });
    expect(res.action).toBe("hold");
    expect(res.nextStage).toBe(1);
    expect(res.rollback).toBe(false);
  });

  test("rolls back immediately and compiles permanent SMT invariant + holdout on SLO breach", () => {
    const res = evaluateProgressiveCanary({
      stage: 10,
      errorRatePct: 3.4,
      p99LatencyMs: 420,
      sampleCount: 400,
      maxErrorRatePct: 1.0,
      maxP99LatencyMs: 250,
      service: "checkout",
    });
    expect(res.action).toBe("rollback_and_compile_invariant");
    expect(res.rollback).toBe(true);
    expect(res.nextStage).toBe(0);
    expect(res.breachedSlos).toHaveLength(2);
    expect(res.compiledInvariant).toContain("@smt-invariant canary-checkout-slo");
    expect(res.holdoutDirective).toContain("checkout");
  });
});
