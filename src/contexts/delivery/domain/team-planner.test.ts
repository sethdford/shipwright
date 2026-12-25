import { describe, expect, test } from "bun:test";
import {
  inferTierFromComplexity,
  planTeam,
  renderTeamPlanMarkdown,
  sizeOnlyRoute,
} from "./team-planner";

describe("TeamPlanner", () => {
  test("infers tiers from complexity and risk labels accurately", () => {
    expect(inferTierFromComplexity(1, [])).toBe("xs");
    expect(inferTierFromComplexity(2, [])).toBe("s");
    expect(inferTierFromComplexity(5, [])).toBe("m");
    expect(inferTierFromComplexity(7, [])).toBe("l");
    expect(inferTierFromComplexity(9, [])).toBe("xl");
    expect(inferTierFromComplexity(5, ["docs"])).toBe("xs");
    expect(inferTierFromComplexity(3, ["security"])).toBe("l");
    expect(inferTierFromComplexity(3, ["migration"])).toBe("xl");
  });

  test("selects solo topology for xs tier", () => {
    const plan = planTeam({ tier: "xs", complexity: 1, labels: [], requestedAgents: 1 });
    expect(plan.topology).toBe("solo");
    expect(plan.roles.map((r) => r.role)).toEqual(["builder"]);
    expect(plan.roles[0]?.model).toBe("sonnet");
    expect(plan.attempts).toBe(1);
  });

  test("selects builder-evaluator topology for s tier", () => {
    const plan = planTeam({ tier: "s", complexity: 3, labels: [], requestedAgents: 1 });
    expect(plan.topology).toBe("builder-evaluator");
    expect(plan.roles.map((r) => r.role)).toEqual(["builder", "evaluator"]);
    expect(plan.roles[1]?.allowedTools).not.toContain("Edit");
  });

  test("selects planner-builder-evaluator topology for m tier", () => {
    const plan = planTeam({ tier: "m", complexity: 5, labels: [], requestedAgents: 1 });
    expect(plan.topology).toBe("planner-builder-evaluator");
    expect(plan.roles.map((r) => r.role)).toEqual(["planner", "builder", "evaluator"]);
  });

  test("selects specialist-squad for l tier and includes security-specialist on security label", () => {
    const plan = planTeam({
      tier: "l",
      complexity: 7,
      labels: ["security", "backend"],
      requestedAgents: 1,
    });
    expect(plan.topology).toBe("specialist-squad");
    expect(plan.roles.map((r) => r.role)).toEqual([
      "planner",
      "architect",
      "builder",
      "security-specialist",
      "evaluator",
    ]);
    expect(plan.attempts).toBe(1);
  });

  test("selects tournament topology for xl tier or multi-attempt routing", () => {
    const xl = planTeam({ tier: "xl", complexity: 9, labels: [], requestedAgents: 1 });
    expect(xl.topology).toBe("tournament");
    expect(xl.attempts).toBe(2);

    const routed = planTeam({
      tier: "m",
      complexity: 5,
      labels: [],
      requestedAgents: 1,
      routeAttempts: 3,
    });
    expect(routed.topology).toBe("tournament");
    expect(routed.attempts).toBe(3);
  });

  test("adds security-specialist even on smaller tiers when auth/security labels are present", () => {
    const plan = planTeam({ tier: "s", complexity: 3, labels: ["auth"], requestedAgents: 1 });
    expect(plan.roles.some((r) => r.role === "security-specialist")).toBe(true);
  });

  test("honors explicit model and effort overrides and renders markdown", () => {
    const plan = planTeam({
      tier: "m",
      complexity: 5,
      labels: [],
      requestedAgents: 1,
      modelOverride: "opus",
      effortOverride: "high",
      budgetUsd: 12.5,
    });
    expect(plan.roles.every((r) => r.model === "opus" && r.effort === "high")).toBe(true);
    expect(plan.budgetUsd).toBe(12.5);
    const md = renderTeamPlanMarkdown(plan);
    expect(md).toContain("# Team Plan");
    expect(md).toContain("planner-builder-evaluator");
    expect(md).toContain("$12.50");
  });

  test("a route for size alone keeps the budget and the attempts of the default team", () => {
    const unsized = { complexity: 5, labels: [], requestedAgents: 1 };
    const xl = sizeOnlyRoute("xl", unsized);
    expect(xl).toEqual({ tier: "xl", attempts: 1, budgetUsd: 12, sizeOnly: true });
    const team = planTeam({ ...unsized, tier: "xl", routeAttempts: 1, budgetUsd: xl?.budgetUsd });
    expect([team.topology, team.attempts, team.budgetUsd]).toEqual(["specialist-squad", 1, 12]);
    expect(sizeOnlyRoute("s", unsized)?.budgetUsd).toBe(12);
  });

  test("a size that `triage label` wrote never makes the run dearer", () => {
    expect(inferTierFromComplexity(5, ["complexity:simple", "type:bug"])).toBe("m");
    expect(inferTierFromComplexity(5, ["complexity:complex"])).toBe("m");
    expect(inferTierFromComplexity(5, ["complexity:epic"])).toBe("m");
    expect(inferTierFromComplexity(5, ["complexity:trivial"])).toBe("xs");
    expect(inferTierFromComplexity(5, ["complexity:simple", "security"])).toBe("l");
  });

  test("a route for size alone never replaces what a person set", () => {
    const unsized = { complexity: 5, labels: [], requestedAgents: 1 };
    expect(sizeOnlyRoute("m", unsized)).toBeUndefined();
    expect(sizeOnlyRoute("xs", { ...unsized, labels: ["security"] })).toBeUndefined();
    expect(sizeOnlyRoute("xs", { ...unsized, complexity: 8 })).toBeUndefined();
    expect(sizeOnlyRoute("xs", { ...unsized, requestedAgents: 2 })).toBeUndefined();
  });
});
