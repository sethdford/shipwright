import { describe, expect, test } from "bun:test";
import { buildDagFromTeamPlan, type DagTaskNode, pathsOverlap, scheduleTaskDag } from "./task-dag";
import { planTeam } from "./team-planner";

const node = (id: string, deps: string[], owned: string[], readOnly = false): DagTaskNode => ({
  id,
  role: "builder",
  title: id,
  goal: id,
  dependsOn: deps,
  ownedPaths: owned,
  model: "sonnet",
  maxBudgetUsd: 1,
  readOnly,
});

describe("task-dag scheduler", () => {
  test("groups independent disjoint-path nodes into parallel waves and serializes overlapping paths", () => {
    expect(pathsOverlap("src/api/users.ts", "src/api")).toBe(true);
    expect(pathsOverlap("src/api", "src/ui")).toBe(false);

    const res = scheduleTaskDag("42", [
      node("api", [], ["src/api"]),
      node("ui", [], ["src/ui"]),
      node("api-extra", [], ["src/api/auth"]),
      node("audit", ["api", "ui", "api-extra"], [], true),
    ]);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    // api and ui run in parallel in wave 0; api-extra overlaps src/api so it defers to wave 1; audit runs in wave 2.
    expect(res.value.waves).toEqual([["api", "ui"], ["api-extra"], ["audit"]]);
  });

  test("fails closed on cycles, self-dependencies, unknown deps, and duplicate ids", () => {
    expect(
      scheduleTaskDag("1", [node("a", ["b"], ["src/a"]), node("b", ["a"], ["src/b"])]).ok,
    ).toBe(false);
    expect(scheduleTaskDag("1", [node("a", ["a"], ["src/a"])]).ok).toBe(false);
    expect(scheduleTaskDag("1", [node("a", ["missing"], ["src/a"])]).ok).toBe(false);
    expect(scheduleTaskDag("1", [node("a", [], ["src/a"]), node("a", [], ["src/b"])]).ok).toBe(
      false,
    );
  });

  test("synthesizes multi-worker parallel DAG from TeamPlan and impacted paths", () => {
    const team = planTeam({
      complexity: 8,
      labels: ["security"],
      requestedAgents: 1,
      budgetUsd: 10,
    });
    const dag = buildDagFromTeamPlan("99", "Harden auth & billing", team, [
      "src/auth/token.ts",
      "src/billing/invoice.ts",
    ]);
    expect(dag.ok).toBe(true);
    if (!dag.ok) return;
    // Wave 0 runs both module builders in parallel; Wave 1 runs test-specialist + read-only security-audit in parallel.
    expect(dag.value.waves[0]).toEqual(["build-1", "build-2"]);
    expect(dag.value.waves[1]).toContain("security-audit");
  });
});
