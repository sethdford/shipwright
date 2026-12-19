import { describe, expect, test } from "bun:test";
import { computeDiscoveryConfidence, patternsOverlap, prioritizeDiscovery } from "./discovery";

describe("learning discovery domain", () => {
  test("detects overlapping file patterns and rejects disjoint paths", () => {
    expect(patternsOverlap("src/auth/*.ts", "src/auth/*.ts")).toBe(true);
    expect(patternsOverlap("src/auth/jwt.ts", "src/auth/*.ts")).toBe(true);
    expect(patternsOverlap("src/auth/*.ts", "lib/db/*.go")).toBe(false);
  });

  test("assigns discovery priorities and bounded confidence scores", () => {
    expect(prioritizeDiscovery("security", "high")).toBe("P0");
    expect(prioritizeDiscovery("info")).toBe("P3");
    const score = computeDiscoveryConfidence(5, 80, 75);
    expect(score).toBeGreaterThanOrEqual(0);
    expect(score).toBeLessThanOrEqual(100);
  });
});
