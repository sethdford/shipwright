import { describe, expect, test } from "bun:test";
import {
  classifyDecisionTier,
  detectDurationAnomaly,
  scoreCandidate,
  updateEmaBaseline,
} from "./decision-engine";

describe("intelligence decision-engine domain", () => {
  test("classifies auto, propose, and draft decision tiers", () => {
    expect(
      classifyDecisionTier({
        id: "1",
        signal: "security",
        category: "security_patch",
        title: "Fix CVE",
        risk_score: 30,
        confidence: 0.95,
      }),
    ).toBe("auto");
    expect(
      classifyDecisionTier({
        id: "2",
        signal: "intelligence",
        category: "new_feature",
        title: "Add auth",
        risk_score: 80,
        confidence: 0.7,
      }),
    ).toBe("draft");
    expect(
      scoreCandidate({
        id: "3",
        signal: "deps",
        category: "deps_patch",
        title: "Bump",
        risk_score: 10,
        confidence: 0.9,
      }).valueScore,
    ).toBeGreaterThan(50);
  });

  test("computes anomalies (2x/3x) and EMA baselines", () => {
    expect(detectDurationAnomaly(181, 60).status).toBe("critical");
    expect(detectDurationAnomaly(150, 60).status).toBe("warning");
    expect(detectDurationAnomaly(119, 60).status).toBe("normal");
    expect(detectDurationAnomaly(100, null).status).toBe("normal");
    expect(updateEmaBaseline(null, 100)).toBe(100);
    expect(updateEmaBaseline(100, 200)).toBe(110);
  });
});
