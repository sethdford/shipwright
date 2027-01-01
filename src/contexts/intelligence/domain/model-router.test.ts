import { describe, expect, test } from "bun:test";
import { pastRuns } from "../../../shared/kernel/past-runs";
import { endedRun } from "../../../testing/past-runs";
import {
  inferProviderFromModel,
  selectCrossFamilyReviewer,
  selectModelForStage,
} from "./model-router";

describe("multi-model ROI router and cross-family adversarial reviewer", () => {
  test("infers provider family from model identifiers", () => {
    expect(inferProviderFromModel("sonnet")).toBe("anthropic");
    expect(inferProviderFromModel("gpt-6.3-astra")).toBe("openai");
    expect(inferProviderFromModel("gemini-4-carbon")).toBe("google");
    expect(inferProviderFromModel("local/qwen2.5-coder-32b")).toBe("local");
  });

  /** Runs that built with sonnet and shipped as often as given, then the same with opus. */
  const built = (sonnet: [number, number], opus: [number, number]) => {
    const sides = [
      ["sonnet", ...sonnet, 1],
      ["claude-opus-5-6", ...opus, 5],
    ] as const;
    const events = sides.flatMap(([model, shipped, runs, usd]) =>
      Array.from({ length: runs }, (_, i) => ({ model, shipped: i < shipped, usd })),
    );
    return pastRuns(
      events.map(({ model, shipped, usd }, i) =>
        endedRun(events.length - i, shipped, {}, [["build", 10, usd, model]]),
      ),
    );
  };
  const choose = (past: ReturnType<typeof built>) =>
    selectModelForStage("build", "L", ["anthropic"], past);

  test("without earlier runs it is the default, and says that nothing proves it", () => {
    expect(selectModelForStage("triage", "S", ["anthropic", "openai"]).model).toBe("haiku");
    const plain = selectModelForStage("build", "L", ["anthropic"]);
    expect(plain).toMatchObject({ model: "opus", basis: "catalog", records: [] });
    expect(plain.reason).toContain("nothing proves it");
  });

  test("a cheaper model takes over only when enough runs show that it is not much worse", () => {
    const proven = choose(built([38, 40], [38, 40]));
    expect(proven).toMatchObject({ model: "sonnet", basis: "record" });
    expect(proven.reason).toContain("sonnet shipped 38 of 40 runs, $1.05 for each");
    // Nine good runs may be luck.
    expect(choose(built([9, 9], [38, 40]))).toMatchObject({ model: "opus", basis: "record" });
    expect(choose(built([25, 40], [38, 40])).model).toBe("opus");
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
