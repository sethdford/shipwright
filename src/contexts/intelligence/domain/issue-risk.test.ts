import { describe, expect, test } from "bun:test";
import { assessRisk, riskOfIssue } from "./issue-risk";

describe("assessRisk", () => {
  test("adds up what makes a wrong change costly, and says why", () => {
    expect(assessRisk("Fix typo")).toEqual({ risk_score: 20, level: "low", factors: [] });
    expect(assessRisk("Refactor auth database migration")).toEqual({
      risk_score: 90,
      level: "critical",
      factors: ["database-schema", "security-sensitive", "high-complexity"],
    });
    expect(assessRisk("Security vulnerability in login").level).toBe("high");
  });

  test("a word inside another word is no risk", () => {
    const harmless = "Show the author's name in the stack trace and block the banner";
    expect(assessRisk(harmless).factors).toEqual([]);
    expect(assessRisk("Two workers race for the lock").factors).toEqual(["concurrency-risk"]);
  });

  test("a plain label counts, and a label that carries an answer does not", () => {
    const risk = (label: string) => riskOfIssue({ title: "x", body: "", labels: [label] }).level;
    expect([risk("auth"), risk("type:security"), risk("risk:high")]).toEqual([
      "medium",
      "low",
      "low",
    ]);
    expect(assessRisk("Add OAuth2 support").factors).toEqual(["security-sensitive"]);
  });

  test("never passes 100", () => {
    const all = "exploit: auth migration rewrite, deadlock in production, breaking change";
    expect(assessRisk(all).risk_score).toBe(100);
  });
});
