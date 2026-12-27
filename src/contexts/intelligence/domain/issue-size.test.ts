import { describe, expect, test } from "bun:test";
import { extractFeatures } from "./features";
import { assessIssue, settledTier } from "./issue-size";

const issue = (title: string, labels: readonly string[] = [], body = "") =>
  assessIssue({ title, body, labels });

describe("assessIssue", () => {
  test("an issue that says nothing about its size is medium, and the reasons say so", () => {
    const vague = issue("Do the thing", [], "word ".repeat(40));
    expect(vague).toMatchObject({ tier: "medium", effort: "m", points: 5, word: "moderate" });
    expect(vague.reasons.at(-1)).toContain("counts as medium");
    expect(issue("Do the thing", ["bug"], "word ".repeat(40)).tier).toBe("small");
    expect(settledTier("large", extractFeatures({ title: "x", body: "", labels: [] }))).toBe(
      "large",
    );
  });

  test("a risky issue gets the template with every check, and stays as big as it is", () => {
    const risky = issue("fix: auth token leaks in production logs", ["bug"]);
    expect([risky.risk.level, risky.route.template]).toEqual(["high", "full"]);
    expect(issue("docs: typo").route.template).toBe("cost-aware");
    expect(risky.tier).toBe("small");
  });

  test("`type:` labels name the kind like plain ones", () => {
    expect(issue("x", ["type:bug"]).kind).toBe("bug");
    expect(issue("x", ["kind/docs"]).kind).toBe("docs");
  });
});
