import { describe, expect, test } from "bun:test";
import { formatDuration } from "../../../shared/kernel/text";
import {
  analyzeContextEfficiency,
  computeIterationModel,
  computeTemplateWeights,
  parsePipelineStateOutcome,
  renderOptimizeReport,
} from "./optimize";
import { analyzeSprintEvents, generateImprovementActions, renderRetroSummary } from "./retro";

describe("retro domain", () => {
  test("formats durations across hours, minutes, and seconds", () => {
    expect(formatDuration(3661)).toBe("1h 1m 1s");
    expect(formatDuration(125)).toBe("2m 5s");
    expect(formatDuration(45)).toBe("45s");
  });

  test("analyzes sprint outcomes and generates targeted improvement actions", () => {
    const analysis = analyzeSprintEvents([
      { type: "pipeline.completed", result: "success", duration_s: 120, agent: "a1" },
      { type: "pipeline.completed", result: "failure", duration_s: 60, agent: "a2" },
      { type: "pipeline.self_heal", stage: "build", duration_s: 90 },
      { type: "pipeline.self_heal", stage: "build" },
      { type: "pipeline.self_heal", stage: "build" },
    ]);
    expect(analysis.total).toBe(2);
    expect(analysis.quality_score).toBe(50);
    expect(analysis.retries).toBe(3);
    const actions = generateImprovementActions(analysis);
    expect(actions.some((a) => a.includes("Improve pipeline success"))).toBe(true);
    expect(actions.some((a) => a.includes("Reduce retry count"))).toBe(true);
    expect(renderRetroSummary(analysis)).toContain("Sprint Summary");
  });
});

describe("optimize domain", () => {
  test("parses pipeline state, computes weights/iterations, and evaluates context efficiency", () => {
    const state =
      "issue: #42\ntemplate: standard\nstatus: success\niterations: 8\ncost: $2.50\ncomplexity: 5\nmodel: sonnet\n";
    const rec = parsePipelineStateOutcome(state, "2026-12-18T00:00:00Z");
    expect(rec.issue).toBe("42");
    expect(rec.cost).toBe(2.5);
    const weights = computeTemplateWeights([rec], "2026-12-18T00:00:00Z");
    expect(weights.weights.standard?.weight).toBeGreaterThan(1);
    const iter = computeIterationModel([rec], "2026-12-18T00:00:00Z");
    expect(iter.complexity_5).toBe(8);
    const ctx = analyzeContextEfficiency([
      { type: "context.budget", utilization_pct: 91, trim_ratio: 10 },
    ]);
    expect(ctx.status).toBe("high_utilization");
    expect(renderOptimizeReport([rec], weights, ctx)).toContain(
      "Shipwright Self-Optimization Report",
    );
  });
});
