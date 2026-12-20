import { describe, expect, test } from "bun:test";
import {
  detectConflictingLessons,
  type ExperienceNode,
  evaluateAntiInflationWeight,
  invalidateStaleExperienceNodes,
  queryPortableExperienceGraph,
} from "./exp-graph";

const BASE_NODES: readonly ExperienceNode[] = [
  {
    id: "exp-1",
    topic: "fence-token",
    directive: "Always pass non-optional FenceToken to durability writes",
    polarity: "require",
    boundFile: "src/shared/kernel/durability.ts",
    boundSymbols: ["WorkQueue", "SideEffects"],
    boundBlobSha: "sha-live-1",
    status: "active",
    weight: 0.7,
    pairedTrials: {
      retrievedSurvived: 9,
      retrievedTotal: 10,
      baselineSurvived: 6,
      baselineTotal: 10,
    },
  },
  {
    id: "exp-inflated",
    topic: "cache-hint",
    directive: "Over-aggressive cache assumption that hurts survival",
    polarity: "require",
    boundFile: "src/shared/kernel/durability.ts",
    boundSymbols: ["WorkQueue"],
    boundBlobSha: "sha-live-1",
    status: "active",
    weight: 0.9,
    pairedTrials: {
      retrievedSurvived: 5,
      retrievedTotal: 10,
      baselineSurvived: 7,
      baselineTotal: 10,
    },
  },
  {
    id: "exp-conflict",
    topic: "fence-token",
    directive: "Never require FenceToken on local SQLite",
    polarity: "forbid",
    boundFile: "src/shared/kernel/durability.ts",
    boundSymbols: ["WorkQueue"],
    boundBlobSha: "sha-live-1",
    status: "active",
    weight: 0.5,
    pairedTrials: {
      retrievedSurvived: 8,
      retrievedTotal: 10,
      baselineSurvived: 6,
      baselineTotal: 10,
    },
  },
];

describe("Anti-Inflation Code-Invalidated ExpGraph (arXiv:2608.00017 / arXiv:2611.03219)", () => {
  test("invalidates lessons automatically when their bound file blob SHA mutates", () => {
    const res = invalidateStaleExperienceNodes(BASE_NODES, {
      "src/shared/kernel/durability.ts": "sha-refactored-2",
    });
    expect(res.invalidatedIds.length).toBe(3);
    expect(res.nodes.every((n) => n.status === "stale_unverified" && n.weight === 0)).toBe(true);
  });

  test("demotes negative-lift lessons to prevent Memory Reward Inflation and detects rule conflicts", () => {
    const [first, second] = BASE_NODES;
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    if (!first || !second) return;
    const good = evaluateAntiInflationWeight(first);
    expect(good.status).toBe("active");
    expect(good.lift).toBe(0.3);

    const inflated = evaluateAntiInflationWeight(second);
    expect(inflated.status).toBe("demoted_inflated");
    expect(inflated.weight).toBe(0);

    const conflicts = detectConflictingLessons(BASE_NODES);
    expect(conflicts.length).toBe(1);
    expect(conflicts[0]?.nodeIds).toEqual(["exp-1", "exp-conflict"]);
  });

  test("retrieves only positive-lift, active, symbol-matched portable lessons", () => {
    const hits = queryPortableExperienceGraph(BASE_NODES, "src/shared/kernel/durability.ts", [
      "WorkQueue",
      "SideEffects",
    ]);
    expect(hits.map((h) => h.id)).toEqual(["exp-1", "exp-conflict"]);
    expect(hits.some((h) => h.id === "exp-inflated")).toBe(false);
  });
});
