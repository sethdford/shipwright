import { describe, expect, test } from "bun:test";
import {
  enforceReviewerDecorrelation,
  inferModelFamily,
  pickDecorrelatedReviewerModel,
} from "./model-decorrelation";

describe("Reviewer & Judge Model-Family Decorrelation (#8994)", () => {
  test("rejects routing plan when review or judge shares builder family", () => {
    const res = enforceReviewerDecorrelation({
      builderModel: "sonnet",
      stageModels: { build: "sonnet", review: "opus", judge: "haiku" },
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.kind).toBe("correlated_review_family");
      expect(res.error.builderFamily).toBe("anthropic");
    }
  });

  test("accepts decorrelated cross-family plan and respects explicit override", () => {
    const clean = enforceReviewerDecorrelation({
      builderModel: "sonnet",
      stageModels: { build: "sonnet", review: "gemini-2.5-pro", judge: "gpt-5.3-codex" },
    });
    expect(clean.ok).toBe(true);
    if (clean.ok) {
      expect(clean.value.decorrelated).toBe(true);
      expect(clean.value.overridden).toBe(false);
      expect(clean.value.reviewerFamilies).toEqual({ review: "google", judge: "openai" });
    }

    const overridden = enforceReviewerDecorrelation({
      builderModel: "sonnet",
      stageModels: { review: "opus" },
      allowCorrelatedOverride: true,
    });
    expect(overridden.ok).toBe(true);
    if (overridden.ok) {
      expect(overridden.value.decorrelated).toBe(false);
      expect(overridden.value.overridden).toBe(true);
    }
  });

  test("pickDecorrelatedReviewerModel fails closed with remediation when no alt family configured", () => {
    expect(inferModelFamily("gemini-2.5-pro")).toBe("google");
    const picked = pickDecorrelatedReviewerModel("sonnet", ["opus", "gemini-2.5-pro"]);
    expect(picked.ok).toBe(true);
    if (picked.ok) expect(picked.value.model).toBe("gemini-2.5-pro");

    const missing = pickDecorrelatedReviewerModel("sonnet", ["opus", "haiku"]);
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.error.kind).toBe("missing_decorrelated_family");
      expect(missing.error.message).toContain("silent same-family fallback is disabled");
    }
  });
});
