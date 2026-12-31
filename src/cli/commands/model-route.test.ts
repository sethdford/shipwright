import { describe, expect, test } from "bun:test";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { fakeWorkspace } from "../../testing/fake-workspace";
import { modelRouteCommand } from "./model-route";

describe("shipwright model-route CLI", () => {
  test("prints ROI routing decision and cross-family adversarial reviewer as JSON", async () => {
    const cap = captureIO();
    const ctx = commandContext(cap, undefined, {}, undefined, { workspace: fakeWorkspace().ws });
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

  test("without --providers it names only models that a call can reach", async () => {
    const plan = async (env: Record<string, string>, ...more: string[]) => {
      const cap = captureIO();
      await modelRouteCommand.run(
        ["plan", ...more],
        commandContext(cap, undefined, env, undefined, { workspace: fakeWorkspace().ws }),
      );
      return cap.outLines.join("");
    };
    // A key alone changes nothing: the runner uses it only with SHIPWRIGHT_MULTI_MODEL.
    const alone = await plan({ OPENAI_API_KEY: "k" });
    expect(alone).toContain("Cross-family reviewer: anthropic/opus (independent=false)");
    expect(alone).toContain("Only anthropic is set up");
    const both = await plan({ OPENAI_API_KEY: "k", SHIPWRIGHT_MULTI_MODEL: "1" });
    expect(both).toContain("independent=true");
    expect(both).not.toContain("google");
    expect(await plan({}, "--providers", "anthropic,google")).toContain("Not set up here: google");
  });
});
