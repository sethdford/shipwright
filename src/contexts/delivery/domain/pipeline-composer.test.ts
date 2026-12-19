import { describe, expect, test } from "bun:test";
import {
  composePipeline,
  downgradeModels,
  estimateIterations,
  insertStage,
  validatePipeline,
} from "./pipeline-composer";

describe("pipeline-composer domain", () => {
  test("composes ordered pipelines and adds security_audit for high risk", () => {
    const p = composePipeline({ risk: "high", complexity: "high" });
    expect(validatePipeline(p).ok).toBe(true);
    expect(p.stages.some((s) => s.id === "security_audit")).toBe(true);
    expect(estimateIterations("standard")).toBeGreaterThanOrEqual(1);
    expect(estimateIterations("high")).toBeLessThanOrEqual(50);
  });

  test("inserts stages, downgrades models, and rejects invalid ordering", () => {
    const p = composePipeline({ complexity: "high" });
    const withLint = insertStage(p, "build", { id: "lint", model: "haiku", enabled: true });
    expect(withLint?.stages[3]?.id).toBe("lint");
    expect(insertStage(p, "nope", { id: "x", model: "haiku", enabled: true })).toBeNull();

    const down = downgradeModels(p, "build");
    expect(down?.stages.find((s) => s.id === "build")?.model).toBe("sonnet");
    expect(downgradeModels(p, "nope")).toBeNull();

    expect(validatePipeline({ stages: [{ id: "test" }, { id: "build" }] }).ok).toBe(false);
    expect(validatePipeline({ stages: [{}] }).ok).toBe(false);
    expect(validatePipeline({}).ok).toBe(false);
  });
});
