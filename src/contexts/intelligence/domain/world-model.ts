/**
 * Moonshot 13 (ADR-0073): Live Causal Codebase World Model.
 *
 * Incremental directed graph of modules, DB tables, SLOs, and taint sinks.
 * Handles empty-string IDs safely, clamps incidentCount & riskScore to [0, 100],
 * deduplicates nodes preserving `isSensitiveSink`, and normalizes `topK >= 0`.
 */
import { byCodeUnit } from "../../../shared/kernel/order";
import { sha256Hex } from "../../../shared/kernel/sha256";

export interface WorldNode {
  readonly id: string;
  readonly kind: "module" | "db_table" | "slo" | "taint_sink";
  readonly owner: string;
  readonly incidentCount: number;
  readonly isSensitiveSink?: boolean;
}

export interface WorldEdge {
  readonly from: string;
  readonly to: string;
  readonly relation: "imports" | "calls" | "writes_table" | "affects_slo" | "flows_to_sink";
}

export interface WorldGraph {
  readonly nodes: readonly WorldNode[];
  readonly edges: readonly WorldEdge[];
}

export interface RankedContextNode {
  readonly id: string;
  readonly distance: number;
  readonly relevanceScore: number;
  readonly owner: string;
}

export interface BlastRadiusReport {
  readonly schema: "causal-world-model-v1";
  readonly targetId: string;
  readonly downstreamImpacted: readonly string[];
  readonly upstreamCallers: readonly string[];
  readonly affectedSlos: readonly string[];
  readonly reachableTaintSinks: readonly string[];
  readonly topContext: readonly RankedContextNode[];
  readonly riskScore: number;
  readonly graphDigest: string;
}

const safeIncidents = (n: number): number => (Number.isFinite(n) && n > 0 ? n : 0);

function bfsDistances(
  start: string,
  adj: ReadonlyMap<string, readonly string[]>,
): Map<string, number> {
  const dist = new Map<string, number>([[start, 0]]);
  const queue: string[] = [start];
  while (queue.length > 0) {
    const cur = queue.shift();
    if (cur === undefined) break;
    const d = dist.get(cur) ?? 0;
    for (const nxt of adj.get(cur) ?? []) {
      if (!dist.has(nxt)) {
        dist.set(nxt, d + 1);
        queue.push(nxt);
      }
    }
  }
  return dist;
}

function dedupeNodes(nodes: readonly WorldNode[]): Map<string, WorldNode> {
  const map = new Map<string, WorldNode>();
  for (const n of nodes) {
    const prev = map.get(n.id);
    if (!prev) {
      map.set(n.id, { ...n, incidentCount: safeIncidents(n.incidentCount) });
    } else {
      map.set(n.id, {
        ...prev,
        incidentCount: Math.max(prev.incidentCount, safeIncidents(n.incidentCount)),
        isSensitiveSink: prev.isSensitiveSink === true || n.isSensitiveSink === true,
      });
    }
  }
  return map;
}

function rankContext(
  nodeById: ReadonlyMap<string, WorldNode>,
  downDist: ReadonlyMap<string, number>,
  upDist: ReadonlyMap<string, number>,
  topK: number,
): RankedContextNode[] {
  const limit = Number.isFinite(topK) ? Math.max(0, Math.floor(topK)) : 5;
  const ranked: RankedContextNode[] = [];
  for (const n of nodeById.values()) {
    const dist = Math.min(
      downDist.get(n.id) ?? Number.POSITIVE_INFINITY,
      upDist.get(n.id) ?? Number.POSITIVE_INFINITY,
    );
    if (!Number.isFinite(dist)) continue;
    const score = Number(
      (100 / (dist + 1) + n.incidentCount * 12 + (n.isSensitiveSink ? 30 : 0)).toFixed(2),
    );
    ranked.push({ id: n.id, distance: dist, relevanceScore: score, owner: n.owner });
  }
  return ranked.toSorted((a, b) => b.relevanceScore - a.relevanceScore).slice(0, limit);
}

function buildAdjacency(edges: readonly WorldEdge[]) {
  const fwd = new Map<string, string[]>();
  const rev = new Map<string, string[]>();
  for (const e of edges) {
    fwd.set(e.from, [...(fwd.get(e.from) ?? []), e.to]);
    rev.set(e.to, [...(rev.get(e.to) ?? []), e.from]);
  }
  return { fwd, rev };
}

function computeRiskScore(
  downstream: readonly string[],
  slos: readonly string[],
  sinks: readonly string[],
  nodeById: ReadonlyMap<string, WorldNode>,
  targetId: string,
): number {
  const incidentSum = downstream.reduce(
    (acc, id) => acc + (nodeById.get(id)?.incidentCount ?? 0),
    nodeById.get(targetId)?.incidentCount ?? 0,
  );
  const raw = downstream.length * 8 + slos.length * 20 + sinks.length * 25 + incidentSum * 5;
  return Math.max(0, Math.min(100, raw));
}

export function analyzeCausalBlastRadius(
  graph: WorldGraph,
  targetId: string,
  topK = 5,
): BlastRadiusReport {
  const nodeById = dedupeNodes(graph.nodes);
  const { fwd, rev } = buildAdjacency(graph.edges);
  const downDist = bfsDistances(targetId, fwd);
  const upDist = bfsDistances(targetId, rev);
  const downstreamImpacted = [...downDist.keys()].filter((id) => id !== targetId).sort(byCodeUnit);
  const upstreamCallers = [...upDist.keys()].filter((id) => id !== targetId).sort(byCodeUnit);
  const affectedSlos = downstreamImpacted.filter((id) => nodeById.get(id)?.kind === "slo");
  const reachableTaintSinks = downstreamImpacted.filter((id) => {
    const n = nodeById.get(id);
    return n?.kind === "taint_sink" || n?.isSensitiveSink === true;
  });
  const riskScore = computeRiskScore(
    downstreamImpacted,
    affectedSlos,
    reachableTaintSinks,
    nodeById,
    targetId,
  );
  return {
    schema: "causal-world-model-v1",
    targetId,
    downstreamImpacted,
    upstreamCallers,
    affectedSlos,
    reachableTaintSinks,
    topContext: rankContext(nodeById, downDist, upDist, topK),
    riskScore,
    graphDigest: sha256Hex(JSON.stringify([targetId, downstreamImpacted, riskScore])),
  };
}
