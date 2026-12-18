import { describe, expect, test } from "bun:test";
import {
  inferProviderFromModel,
  selectCrossFamilyReviewer,
  selectModelForStage,
} from "./model-router";

describe("multi-model ROI router and cross-family adversarial reviewer", () => {
  test("infers provider family from model identifiers", () => {
    expect(inferProviderFromModel("claude-sonnet-4-6")).toBe("anthropic");
    expect(inferProviderFromModel("gpt-5.3-codex")).toBe("openai");
    expect(inferProviderFromModel("gemini-2.5-pro")).toBe("google");
    expect(inferProviderFromModel("local/qwen2.5-coder-32b")).toBe("local");
  });

  test("routes fast/cheap models for triage and uses ROI history when sampleCount >= 3", () => {
    const fast = selectModelForStage("triage", "S", ["anthropic", "openai", "google"]);
    expect(fast.model).toBe("gemini-2.5-flash");

    const roiWinner = selectModelForStage(
      "build",
      "L",
      ["anthropic", "openai", "google"],
      [
        {
          model: "gpt-5.3-codex",
          passRatePct: 94,
          avgMutationKillPct: 86,
          costPerMergedPrUsd: 1.4,
          sampleCount: 12,
        },
        {
          model: "claude-opus-4-6",
          passRatePct: 95,
          avgMutationKillPct: 88,
          costPerMergedPrUsd: 5.5,
          sampleCount: 12,
        },
        {
          model: "gemini-2.5-pro",
          passRatePct: 82,
          avgMutationKillPct: 75,
          costPerMergedPrUsd: 2.1,
          sampleCount: 12,
        },
      ],
    );
    expect(roiWinner.provider).toBe("openai");
    expect(roiWinner.model).toBe("gpt-5.3-codex");
    expect(roiWinner.reason).toContain("ROI-selected");
  });

  test("enforces independent model family for cross-model adversarial review", () => {
    const cross = selectCrossFamilyReviewer("anthropic", ["anthropic", "openai", "google"]);
    expect(cross.independentFamily).toBe(true);
    expect(cross.reviewerProvider).not.toBe("anthropic");

    const single = selectCrossFamilyReviewer("anthropic", ["anthropic"]);
    expect(single.independentFamily).toBe(false);
    expect(single.reviewerProvider).toBe("anthropic");
  });
});
