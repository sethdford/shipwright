import { describe, expect, test } from "bun:test";
import type { CostRecord } from "./cost";
import {
  learningJson,
  modelsByStage,
  renderLearningLines,
  summarizeLearning,
} from "./learning-summary";

const e = (stage: string, model: string, costUsd: number): CostRecord => ({
  inputTokens: 1,
  outputTokens: 1,
  model,
  stage,
  issue: "1",
  costUsd,
  costSource: "reported",
  ts: "2026-01-01T00:00:00Z",
  tsEpoch: 1767225600,
});

const fixture = [
  e("build", "sonnet", 1),
  e("build", "opus", 2),
  e("build", "sonnet", 0.5),
  e("plan", "opus", 3),
  e("review", "haiku", 0.25),
  e("", "opus", 4),
  e("plan", "", 1),
];

describe("models by stage", () => {
  test("AC-1: groups calls and cost per stage and model, ordered by stage then cost", () => {
    const rows = modelsByStage(fixture).map((r) => [r.stage, r.model, r.calls, r.costUsd]);
    expect(rows).toEqual([
      ["build", "opus", 1, 2],
      ["build", "sonnet", 2, 1.5],
      ["plan", "opus", 1, 3],
      ["plan", "unknown", 1, 1],
      ["review", "haiku", 1, 0.25],
      ["unknown", "opus", 1, 4],
    ]);
    expect(
      modelsByStage([e("a", "x", 1), e("a", "x", 2), e("b", "x", 5)]).map((r) => r.calls),
    ).toEqual([2, 1]);
  });

  test("AC-1: text lists each stage with its models, calls and cost", () => {
    const text = renderLearningLines(summarizeLearning([], fixture)).join("\n");
    expect(text).toContain("Models by stage");
    expect(text).not.toContain("Models by stage: no data");
    expect(text).toMatch(/sonnet\s+2 calls\s+\$1\.50/);
    expect(text).toMatch(/opus\s+1 calls?\s+\$2\.00/);
    expect(text).toMatch(/haiku\s+1 calls?\s+\$0\.25/);
    expect(text).toContain("build");
    expect(text).toContain("review");
    expect(text).toContain("unknown");
  });

  test("AC-2: JSON has the same rows", () => {
    const json = learningJson(summarizeLearning([], fixture)) as Record<string, unknown>;
    expect(json.models_by_stage).toEqual([
      { stage: "build", model: "opus", calls: 1, cost_usd: 2 },
      { stage: "build", model: "sonnet", calls: 2, cost_usd: 1.5 },
      { stage: "plan", model: "opus", calls: 1, cost_usd: 3 },
      { stage: "plan", model: "unknown", calls: 1, cost_usd: 1 },
      { stage: "review", model: "haiku", calls: 1, cost_usd: 0.25 },
      { stage: "unknown", model: "opus", calls: 1, cost_usd: 4 },
    ]);
  });

  test("AC-3: an empty ledger gives empty JSON rows and a single no-data line", () => {
    const l = summarizeLearning([], []);
    expect((learningJson(l) as Record<string, unknown>).models_by_stage).toEqual([]);
    const lines = renderLearningLines(l).filter((x) => x.includes("Models by stage"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/no data/i);
  });
});
