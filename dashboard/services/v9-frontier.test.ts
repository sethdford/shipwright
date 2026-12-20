import { describe, expect, it } from "vitest";
import { loadV9FrontierScorecard } from "./v9-frontier.js";

describe("GET /api/frontier/v9 scorecard service", () => {
  it("reports all 6 Shipwright v9.0 Post-Late-2026-Frontier engines under ADR-0034", () => {
    const card = loadV9FrontierScorecard("9.0.0");
    expect(card.schema).toBe(1);
    expect(card.version).toBe("9.0.0");
    expect(card.adr).toBe("ADR-0034");
    expect(card.generation).toBe("post-late-2026-frontier");
    expect(card.enginesActive).toBe(6);
    expect(card.totalEngines).toBe(6);
    expect(card.engines.map((e) => e.id)).toEqual([
      "V9_1_SWE_FUZZ",
      "V9_2_HARNESS_TAX",
      "V9_3_EXP_GRAPH",
      "V9_4_VERIFIED_GUARDS",
      "V9_5_COUNTERFACTUAL_TOM",
      "V9_6_ALPHAEVOLVE_EQ",
    ]);
  });
});
