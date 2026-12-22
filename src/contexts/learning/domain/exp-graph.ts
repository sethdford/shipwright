/**
 * Shipwright v9.0 Pillar 3 (`ExpGraph` + `arXiv:2608.00017` "Memory Reward Inflation" +
 * `arXiv:2611.03219` "Continual Evolution without Forgetting", Nov 2026):
 * Anti-Inflation, Code-Invalidated Portable Experience Graph (F1 pure domain).
 *
 * Prevents two fatal failure modes of self-improving coding agents:
 *   1. Stale rules after refactors — every node binds to `(boundFile, boundSymbols, boundBlobSha)`
 *      and auto-invalidates to `stale_unverified` whenever the underlying blob mutates.
 *   2. Memory Reward Inflation — every rule must beat baseline on paired holdout survival;
 *      rules with `lift <= 0` are automatically demoted to `demoted_inflated` (weight 0).
 */

export type ExperienceNodeStatus = "active" | "stale_unverified" | "demoted_inflated";

export interface PairedSurvivalStats {
  readonly retrievedSurvived: number;
  readonly retrievedTotal: number;
  readonly baselineSurvived: number;
  readonly baselineTotal: number;
}

export interface ExperienceNode {
  readonly id: string;
  readonly topic: string;
  readonly directive: string;
  readonly polarity: "require" | "forbid";
  readonly boundFile: string;
  readonly boundSymbols: readonly string[];
  readonly boundBlobSha: string;
  readonly status: ExperienceNodeStatus;
  readonly weight: number; // 0..1
  readonly pairedTrials: PairedSurvivalStats;
}

export interface ExperienceConflict {
  readonly topic: string;
  readonly boundFile: string;
  readonly nodeIds: readonly [string, string];
  readonly detail: string;
}

export interface AntiInflationVerdict {
  readonly nodeId: string;
  readonly retrievedRate: number;
  readonly baselineRate: number;
  readonly lift: number;
  readonly status: ExperienceNodeStatus;
  readonly weight: number;
}

function rate(ok: number, total: number): number {
  return total > 0 ? Math.round((ok / total) * 10000) / 10000 : 0;
}

/** Auto-invalidates experience nodes whose bound file blob SHA changed or was removed. */
export function invalidateStaleExperienceNodes(
  nodes: readonly ExperienceNode[],
  currentBlobsByFile: Readonly<Record<string, string | undefined>>,
): {
  readonly nodes: readonly ExperienceNode[];
  readonly invalidatedIds: readonly string[];
} {
  const invalidatedIds: string[] = [];
  const next = nodes.map((node) => {
    const liveSha = currentBlobsByFile[node.boundFile];
    if (!liveSha || liveSha !== node.boundBlobSha) {
      if (node.status === "active") invalidatedIds.push(node.id);
      return { ...node, status: "stale_unverified" as const, weight: 0 };
    }
    return node;
  });
  return { nodes: next, invalidatedIds };
}

/** Detects contradictory active lessons (`require` vs `forbid`) on the same file and topic. */
export function detectConflictingLessons(
  nodes: readonly ExperienceNode[],
): readonly ExperienceConflict[] {
  const active = nodes.filter((n) => n.status === "active");
  const conflicts: ExperienceConflict[] = [];
  for (let i = 0; i < active.length; i++) {
    const a = active[i];
    if (!a) continue;
    for (let j = i + 1; j < active.length; j++) {
      const b = active[j];
      if (!b) continue;
      if (a.boundFile === b.boundFile && a.topic === b.topic && a.polarity !== b.polarity) {
        conflicts.push({
          topic: a.topic,
          boundFile: a.boundFile,
          nodeIds: [a.id, b.id],
          detail: `Conflicting lessons '${a.id}' (${a.polarity}) vs '${b.id}' (${b.polarity}) on ${a.boundFile}#${a.topic}`,
        });
      }
    }
  }
  return conflicts;
}

/** Enforces paired holdout survival gating to eliminate Memory Reward Inflation (arXiv:2608.00017). */
export function evaluateAntiInflationWeight(
  node: ExperienceNode,
  minTrials = 5,
): AntiInflationVerdict {
  const { retrievedSurvived, retrievedTotal, baselineSurvived, baselineTotal } = node.pairedTrials;
  const retrievedRate = rate(retrievedSurvived, retrievedTotal);
  const baselineRate = rate(baselineSurvived, baselineTotal);
  const lift = Math.round((retrievedRate - baselineRate) * 10000) / 10000;
  if (node.status === "stale_unverified") {
    return {
      nodeId: node.id,
      retrievedRate,
      baselineRate,
      lift,
      status: "stale_unverified",
      weight: 0,
    };
  }
  if (retrievedTotal >= minTrials && baselineTotal >= minTrials && lift <= 0) {
    return {
      nodeId: node.id,
      retrievedRate,
      baselineRate,
      lift,
      status: "demoted_inflated",
      weight: 0,
    };
  }
  const weight =
    retrievedTotal >= minTrials && baselineTotal >= minTrials
      ? Math.min(1, Math.round((0.35 + lift * 2.5) * 1000) / 1000)
      : Math.min(0.4, node.weight);
  return { nodeId: node.id, retrievedRate, baselineRate, lift, status: "active", weight };
}

/** Retrieves model-agnostic, verified positive-lift lessons matching target file/symbols. */
export function queryPortableExperienceGraph(
  nodes: readonly ExperienceNode[],
  targetFile: string,
  targetSymbols: readonly string[],
  topK = 5,
): readonly ExperienceNode[] {
  const symSet = new Set(targetSymbols);
  const scored: { readonly node: ExperienceNode; readonly score: number }[] = [];
  for (const node of nodes) {
    const verdict = evaluateAntiInflationWeight(node);
    if (verdict.status !== "active" || verdict.weight <= 0) continue;
    const sameFile = node.boundFile === targetFile;
    const sharedSyms = node.boundSymbols.filter((s) => symSet.has(s)).length;
    if (!sameFile && sharedSyms === 0) continue;
    const relevance = (sameFile ? 1 : 0) + sharedSyms * 0.5;
    scored.push({
      node: { ...node, status: verdict.status, weight: verdict.weight },
      score: verdict.weight * relevance,
    });
  }
  return scored
    .toSorted((a, b) => b.score - a.score || a.node.id.localeCompare(b.node.id))
    .slice(0, topK)
    .map((x) => x.node);
}
