import { describe, expect, test } from "bun:test";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { modelRouteCommand } from "./model-route";

describe("shipwright model-route CLI", () => {
  test("prints ROI routing decision and cross-family adversarial reviewer as JSON", async () => {
    const cap = captureIO();
    const ctx = commandContext(cap);
    const code = await modelRouteCommand.run(
      [
        "plan",
        "--stage",
        "build",
        "--tier",
        "L",
        "--providers",
        "anthropic,openai,google",
        "--json",
      ],
      ctx,
    );
    expect(code).toBe(0);
    const parsed = JSON.parse(cap.outLines.join("")) as {
      decision: { provider: string; model: string };
      crossFamilyReview: { independentFamily: boolean; reviewerProvider: string };
    };
    expect(parsed.decision.model).toBeTruthy();
    expect(parsed.crossFamilyReview.independentFamily).toBe(true);
    expect(parsed.crossFamilyReview.reviewerProvider).not.toBe(parsed.decision.provider);
  });

  test("lists the multi-provider model catalog", async () => {
    const cap = captureIO();
    const ctx = commandContext(cap);
    const code = await modelRouteCommand.run(["catalog", "--json"], ctx);
    expect(code).toBe(0);
    const parsed = JSON.parse(cap.outLines.join("")) as { models: Array<{ provider: string }> };
    const providers = new Set(parsed.models.map((m) => m.provider));
    expect(providers.has("anthropic")).toBe(true);
    expect(providers.has("openai")).toBe(true);
    expect(providers.has("google")).toBe(true);
    expect(providers.has("local")).toBe(true);
  });
});
