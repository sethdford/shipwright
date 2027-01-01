import { describe, expect, test } from "bun:test";
import { formatDuration } from "../../../shared/kernel/text";
import { analyzeSprintEvents, renderRetroSummary } from "./retro";

describe("retro domain", () => {
  test("formats durations across hours, minutes, and seconds", () => {
    expect(formatDuration(3661)).toBe("1h 1m 1s");
    expect(formatDuration(125)).toBe("2m 5s");
    expect(formatDuration(45)).toBe("45s");
  });

  test("analyzes sprint outcomes", () => {
    const analysis = analyzeSprintEvents([
      { type: "pipeline.completed", result: "success", duration_s: 120, agent: "a1" },
      { type: "pipeline.completed", result: "failure", duration_s: 60, agent: "a2" },
      { type: "pipeline.self_heal", stage: "build", duration_s: 90 },
      { type: "pipeline.self_heal", stage: "build" },
      { type: "pipeline.self_heal", stage: "build" },
    ]);
    expect(analysis).toMatchObject({ total: 2, quality_score: 50, retries: 3 });
    expect(renderRetroSummary(analysis)).toContain("Sprint Summary");
  });
});
