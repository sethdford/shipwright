/**
 * Track 40 (`ProofSquash` from `sethdford/ai-research`): Provably Sound Proof-DAG Slicer,
 * Single-Use Helper Chain Contractor, Dominator Cutset Extractor & Minimal Human Review
 * Blueprint Compiler (F1 pure domain).
 *
 * Implements the 4 core ProofSquash soundness operations:
 *   1. Reverse-reachability slicing from target roots (eliminates dead/unreferenced nodes)
 *   2. Single-use helper chain contraction (`inDegree === 1 && outDegree === 1`)
 *   3. Iterative dominator computation to surface the minimal load-bearing review cutset
 *   4. Markdown blueprint rendering for `G7_REVIEW_EXCEPTION` human-escalated PRs
 */

export type ProofNodeKind = "root_target" | "invariant" | "helper" | "evidence";

export interface ProofDagNode {
  readonly id: string;
  readonly label: string;
  readonly kind: ProofNodeKind;
  readonly deps: readonly string[];
  readonly critical?: boolean;
}

export interface ContractedChain {
  readonly kept: string;
  readonly absorbed: readonly string[];
}

export interface SquashedBlueprint {
  readonly originalNodeCount: number;
  readonly reachableNodeCount: number;
  readonly deadNodesSliced: readonly string[];
  readonly contractedChains: readonly ContractedChain[];
  readonly skeletonNodes: readonly ProofDagNode[];
  readonly dominatorCutset: readonly string[];
  readonly compressionPct: number;
  readonly markdown: string;
}

function collectReachable(
  nodeMap: ReadonlyMap<string, ProofDagNode>,
  roots: readonly string[],
): Set<string> {
  const visited = new Set<string>();
  const stack = [...roots];
  while (stack.length > 0) {
    const id = stack.pop();
    if (!id || visited.has(id)) continue;
    const node = nodeMap.get(id);
    if (!node) continue;
    visited.add(id);
    for (const dep of node.deps) {
      if (!visited.has(dep) && nodeMap.has(dep)) stack.push(dep);
    }
  }
  return visited;
}

function computeInDegrees(nodes: readonly ProofDagNode[]): Map<string, number> {
  const deg = new Map<string, number>();
  for (const n of nodes) deg.set(n.id, 0);
  for (const n of nodes) {
    for (const d of n.deps) {
      if (deg.has(d)) deg.set(d, (deg.get(d) ?? 0) + 1);
    }
  }
  return deg;
}

interface MutableNodeEntry {
  readonly node: ProofDagNode;
  deps: string[];
  readonly absorbed: string[];
}

function absorbSingleUseDeps(
  entry: MutableNodeEntry,
  map: ReadonlyMap<string, MutableNodeEntry>,
  inDeg: ReadonlyMap<string, number>,
  rootSet: ReadonlySet<string>,
  removed: Set<string>,
): void {
  let changed = true;
  while (changed) {
    changed = false;
    const nextDeps: string[] = [];
    for (const depId of entry.deps) {
      const child = map.get(depId);
      const canAbsorb =
        child &&
        !removed.has(depId) &&
        !rootSet.has(depId) &&
        child.node.kind === "helper" &&
        !child.node.critical &&
        (inDeg.get(depId) ?? 0) === 1 &&
        child.deps.length === 1;
      if (canAbsorb && child) {
        removed.add(depId);
        entry.absorbed.push(depId, ...child.absorbed);
        nextDeps.push(...child.deps);
        changed = true;
      } else {
        nextDeps.push(depId);
      }
    }
    entry.deps = [...new Set(nextDeps)];
  }
}

function contractSingleUseHelpers(
  reachable: readonly ProofDagNode[],
  rootSet: ReadonlySet<string>,
): { readonly skeleton: readonly ProofDagNode[]; readonly chains: readonly ContractedChain[] } {
  const idSet = new Set(reachable.map((r) => r.id));
  const map = new Map<string, MutableNodeEntry>();
  for (const n of reachable) {
    map.set(n.id, { node: n, deps: n.deps.filter((d) => idSet.has(d)), absorbed: [] });
  }
  const inDeg = computeInDegrees(reachable);
  const removed = new Set<string>();
  for (const entry of map.values()) {
    if (!removed.has(entry.node.id)) absorbSingleUseDeps(entry, map, inDeg, rootSet, removed);
  }
  const skeleton: ProofDagNode[] = [];
  const chains: ContractedChain[] = [];
  for (const entry of map.values()) {
    if (removed.has(entry.node.id)) continue;
    skeleton.push({ ...entry.node, deps: entry.deps });
    if (entry.absorbed.length > 0) chains.push({ kept: entry.node.id, absorbed: entry.absorbed });
  }
  return { skeleton, chains };
}

function predecessorsOf(skeleton: readonly ProofDagNode[]): ReadonlyMap<string, string[]> {
  const preds = new Map<string, string[]>(skeleton.map((n) => [n.id, []]));
  for (const n of skeleton) {
    for (const d of n.deps) preds.get(d)?.push(n.id);
  }
  return preds;
}

/** What every one of the sets holds. */
function inAll(sets: readonly ReadonlySet<string>[]): Set<string> {
  const [first, ...others] = sets;
  return new Set([...(first ?? [])].filter((x) => others.every((set) => set.has(x))));
}

/** The dominators of each node: the nodes that every path from a root to it goes through. */
function dominators(
  skeleton: readonly ProofDagNode[],
  rootSet: ReadonlySet<string>,
): ReadonlyMap<string, ReadonlySet<string>> {
  const allIds = skeleton.map((n) => n.id);
  const preds = predecessorsOf(skeleton);
  const dom = new Map<string, Set<string>>();
  for (const id of allIds) dom.set(id, rootSet.has(id) ? new Set([id]) : new Set(allIds));
  const inner = allIds.filter((id) => !rootSet.has(id) && preds.get(id)?.length);
  let changed = true;
  for (let guard = 0; changed && guard < allIds.length + 2; guard++) {
    changed = false;
    for (const id of inner) {
      const next = inAll((preds.get(id) ?? []).map((p) => dom.get(p) ?? new Set<string>()));
      next.add(id);
      if (dom.get(id)?.size === next.size) continue;
      dom.set(id, next);
      changed = true;
    }
  }
  return dom;
}

const mustStay = (n: ProofDagNode): boolean =>
  n.critical || n.kind === "invariant" || n.kind === "root_target" || n.deps.length === 0;

function computeDominatorCutset(
  skeleton: readonly ProofDagNode[],
  rootSet: ReadonlySet<string>,
): readonly string[] {
  const dom = dominators(skeleton, rootSet);
  return [...new Set(skeleton.filter(mustStay).flatMap((n) => [...(dom.get(n.id) ?? [])]))];
}

function renderBlueprintMarkdown(
  origCount: number,
  dead: readonly string[],
  chains: readonly ContractedChain[],
  skeleton: readonly ProofDagNode[],
  cutset: readonly string[],
  compressionPct: number,
): string {
  const spine = cutset.map((c) => `\`${c}\``).join(" → ") || "none";
  const lines = [
    "## ProofSquash Minimal Review Blueprint",
    `- **DAG Compression:** ${origCount} -> ${skeleton.length} load-bearing nodes (${compressionPct}% reduction · ${dead.length} dead sliced · ${chains.length} helper chain(s) contracted)`,
    `- **Dominator Cutset (Must-Review Spine):** ${spine}`,
  ];
  if (chains.length > 0) {
    const summary = chains
      .map((c) => `\`${c.kept}\` absorbed [${c.absorbed.join(", ")}]`)
      .join("; ");
    lines.push(`- **Contracted Helpers:** ${summary}`);
  }
  for (const n of skeleton.slice(0, 12)) {
    const deps = n.deps.map((d) => `\`${d}\``).join(", ");
    const depStr = n.deps.length > 0 ? ` → ${deps}` : "";
    lines.push(`  - [${n.kind}] \`${n.id}\`: ${n.label}${depStr}`);
  }
  return lines.join("\n");
}

/** Slices dead declarations, contracts helper chains, and computes the minimal review blueprint. */
export function squashProofDag(
  nodes: readonly ProofDagNode[],
  targetIds: readonly string[],
): SquashedBlueprint {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const roots =
    targetIds.length > 0
      ? targetIds.filter((id) => nodeMap.has(id))
      : nodes.filter((n) => n.kind === "root_target").map((n) => n.id);
  const rootSet = new Set(roots);
  const reachableSet = collectReachable(nodeMap, roots);
  const reachable = nodes.filter((n) => reachableSet.has(n.id));
  const deadNodesSliced = nodes.filter((n) => !reachableSet.has(n.id)).map((n) => n.id);
  const { skeleton, chains } = contractSingleUseHelpers(reachable, rootSet);
  const dominatorCutset = computeDominatorCutset(skeleton, rootSet);
  const compressionPct =
    nodes.length === 0 ? 0 : Math.round(((nodes.length - skeleton.length) / nodes.length) * 100);
  return {
    originalNodeCount: nodes.length,
    reachableNodeCount: reachable.length,
    deadNodesSliced,
    contractedChains: chains,
    skeletonNodes: skeleton,
    dominatorCutset,
    compressionPct,
    markdown: renderBlueprintMarkdown(
      nodes.length,
      deadNodesSliced,
      chains,
      skeleton,
      dominatorCutset,
      compressionPct,
    ),
  };
}

/** Compiles a ProofSquash review blueprint directly from changed files and human-exception paths. */
export function compileExceptionReviewBlueprint(
  changedFiles: readonly string[],
  exceptionFiles: readonly {
    readonly path: string;
    readonly category: string;
    readonly reason: string;
  }[],
): SquashedBlueprint {
  const excMap = new Map(exceptionFiles.map((e) => [e.path, e]));
  const supportFiles = changedFiles.filter((f) => !excMap.has(f));
  const nodes: ProofDagNode[] = [];
  for (const e of exceptionFiles) {
    nodes.push({
      id: e.path,
      label: `[${e.category}] ${e.reason}`,
      kind: "root_target",
      deps: supportFiles.slice(0, 6),
      critical: true,
    });
  }
  for (const f of supportFiles) {
    const isTest = /\.(?:test|spec)\.[a-z]+$/i.test(f);
    nodes.push({
      id: f,
      label: isTest ? "Verification test evidence" : "Supporting implementation change",
      kind: isTest ? "evidence" : "helper",
      deps: [],
    });
  }
  return squashProofDag(
    nodes,
    exceptionFiles.map((e) => e.path),
  );
}
