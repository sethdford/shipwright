import { selectBestEquivalentCandidate, verifyBehavioralEquivalence } from "../../intelligence";
import {
  type ExperienceNode,
  evaluateAntiInflationWeight,
  invalidateStaleExperienceNodes,
} from "../../learning";
import type { DemoStageResult } from "../domain/demo";
import { timedStage } from "./demo-stage";

const DEMO_EXP_NODES: readonly ExperienceNode[] = [
  {
    id: "n-stale",
    topic: "auth",
    directive: "Old auth rule",
    polarity: "require",
    boundFile: "src/auth.ts",
    boundSymbols: ["verify"],
    boundBlobSha: "sha-old",
    status: "active",
    weight: 0.9,
    pairedTrials: {
      retrievedSurvived: 8,
      retrievedTotal: 10,
      baselineSurvived: 5,
      baselineTotal: 10,
    },
  },
  {
    id: "n-inflated",
    topic: "style",
    directive: "Unhelpful rule",
    polarity: "require",
    boundFile: "src/app.ts",
    boundSymbols: ["run"],
    boundBlobSha: "sha-live",
    status: "active",
    weight: 0.8,
    pairedTrials: {
      retrievedSurvived: 5,
      retrievedTotal: 10,
      baselineSurvived: 7,
      baselineTotal: 10,
    },
  },
];

export async function stageV9ExpGraph(): Promise<DemoStageResult> {
  return timedStage("v9-expgraph", "v9 Anti-Inflation Code-Invalidated ExpGraph", async () => {
    const inv = invalidateStaleExperienceNodes(DEMO_EXP_NODES, {
      "src/auth.ts": "sha-new",
      "src/app.ts": "sha-live",
    });
    const inflatedNode = inv.nodes.find((n) => n.id === "n-inflated");
    const anti = inflatedNode ? evaluateAntiInflationWeight(inflatedNode) : null;
    const passed =
      inv.invalidatedIds.includes("n-stale") &&
      anti?.status === "demoted_inflated" &&
      anti.weight === 0;
    return {
      passed,
      detail: `invalidated=[${inv.invalidatedIds.join(",")}] antiInflation=${String(anti?.status ?? "?")} (lift=${String(anti?.lift ?? 0)})`,
    };
  });
}

export async function stageV9AlphaEvolve(): Promise<DemoStageResult> {
  return timedStage("v9-alphaevolve", "v9 AlphaEvolve Equivalence-Proved Evolution", async () => {
    const base = (xs: readonly number[]) => [...xs].sort((a, b) => a - b)[xs.length - 1] ?? 0;
    const fastOk = (xs: readonly number[]) => xs.reduce((m, x) => Math.max(x, m), xs[0] ?? 0);
    const fastBuggy = (xs: readonly number[]) => xs[0] ?? 0;
    const okEq = verifyBehavioralEquivalence(base, fastOk, [[], [4], [-3, 9, 2]]);
    const badEq = verifyBehavioralEquivalence(base, fastBuggy, [[], [4], [-3, 9, 2]]);
    const sel = selectBestEquivalentCandidate(
      [
        {
          id: "buggy-10x",
          label: "Fast buggy",
          equivalent: badEq.equivalent,
          checkedCases: badEq.checkedCount,
          latencyMs: 10,
          memoryKb: 128,
        },
        {
          id: "linear-max",
          label: "O(n) linear max",
          equivalent: okEq.equivalent,
          checkedCases: okEq.checkedCount,
          latencyMs: 35,
          memoryKb: 200,
        },
      ],
      { latencyMs: 100, memoryKb: 256 },
    );
    return {
      passed: sel.winnerId === "linear-max" && !badEq.equivalent && okEq.equivalent,
      detail: `winner=${String(sel.winnerId)} vetoed=buggy-10x speedup=${String(sel.evaluations.find((e) => e.id === "linear-max")?.speedupRatio ?? 0)}x`,
    };
  });
}
