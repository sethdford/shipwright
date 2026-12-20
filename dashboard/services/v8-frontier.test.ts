import { describe, expect, it } from "vitest";
import { loadV8FrontierScorecard } from "./v8-frontier.js";

describe("GET /api/frontier/v8 scorecard service", () => {
  it("reports all 6 Shipwright v8.0 Beyond-Late-2026-Frontier engines and hybrid_pq_v1 scheme", () => {
    const card = loadV8FrontierScorecard("8.0.0");
    expect(card.schema).toBe(1);
    expect(card.adr).toBe("ADR-0033");
    expect(card.enginesActive).toBe(6);
    expect(card.totalEngines).toBe(6);
    expect(card.pqSignatureScheme).toContain("WOTS-SHA256-w16");
    expect(card.engines.map((e) => e.id)).toEqual([
      "V8_1_SPEC_FAITHFULNESS",
      "V8_2_PASAC_BOUNDARY",
      "V8_3_SELECTIVE_VERIFIER",
      "V8_4_SGVR_CLARITY",
      "V8_5_RELEASE_CAMPAIGN",
      "V8_6_SOCRATIC_PQ",
    ]);
  });
});
