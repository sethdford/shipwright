/**
 * Pure F1 MemTrace — State-Consistent Provenance Memory Graph (arXiv:2610.04838, Oct 2026).
 *
 * Every working-memory trace recorded during a build loop is anchored to the exact `(path, hash)`
 * content digests of the files observed at that iteration. When any anchored file changes or is
 * deleted in a later iteration, `reconcileMemTrace` deterministically evicts all dependent traces
 * so the builder never acts on stale pre-edit observations.
 */

export type MemoryTraceKind = "observation" | "test_signal" | "critic_defect" | "hypothesis";

export interface FileAnchor {
  readonly path: string;
  readonly hash: string;
}

export interface MemoryTraceNode {
  readonly id: string;
  readonly iteration: number;
  readonly kind: MemoryTraceKind;
  readonly anchors: readonly FileAnchor[];
  readonly summary: string;
  readonly valid: boolean;
  readonly invalidatedAtIteration?: number;
  readonly invalidatedByPath?: string;
}

export interface MemTraceGraph {
  readonly nodes: readonly MemoryTraceNode[];
  readonly totalRecorded: number;
  readonly totalInvalidated: number;
}

export interface RecordTraceInput {
  readonly iteration: number;
  readonly kind: MemoryTraceKind;
  readonly anchors: readonly FileAnchor[];
  readonly summary: string;
}

const MAX_MEMTRACE_NODES = 24;
const MAX_SUMMARY_CHARS = 180;
const MAX_RENDER_VALID = 8;
const MAX_RENDER_STALE = 4;

export function emptyMemTrace(): MemTraceGraph {
  return { nodes: [], totalRecorded: 0, totalInvalidated: 0 };
}

/** Converts a `{ path -> hash }` snapshot into sorted, normalized `FileAnchor[]`. */
export function anchorsFromHashes(hashes: Readonly<Record<string, string>>): readonly FileAnchor[] {
  return Object.entries(hashes)
    .filter(([p, h]) => p.trim().length > 0 && h.trim().length > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(0, 12)
    .map(([path, hash]) => ({ path: path.replace(/^\.\//, ""), hash }));
}

function cleanSummary(raw: string): string {
  const flat = raw.replace(/\s+/g, " ").trim();
  return flat.length <= MAX_SUMMARY_CHARS ? flat : `${flat.slice(0, MAX_SUMMARY_CHARS - 1)}…`;
}

/** Records a provenance-anchored trace node into the MemTrace graph. */
export function recordMemoryTrace(graph: MemTraceGraph, input: RecordTraceInput): MemTraceGraph {
  const summary = cleanSummary(input.summary);
  if (!summary) return graph;
  const duplicate = graph.nodes.some(
    (n) => n.valid && n.kind === input.kind && n.summary === summary,
  );
  if (duplicate) return graph;
  const seq = graph.totalRecorded + 1;
  const node: MemoryTraceNode = {
    id: `mt-${input.iteration}-${seq}`,
    iteration: input.iteration,
    kind: input.kind,
    anchors: input.anchors,
    summary,
    valid: true,
  };
  const nodes = [...graph.nodes, node].slice(-MAX_MEMTRACE_NODES);
  return { ...graph, nodes, totalRecorded: seq };
}

function findStaleAnchor(
  node: MemoryTraceNode,
  liveFileHashes: Readonly<Record<string, string>>,
): string | null {
  for (const anchor of node.anchors) {
    const liveHash = liveFileHashes[anchor.path];
    if (liveHash !== undefined && liveHash !== anchor.hash) {
      return anchor.path;
    }
  }
  return null;
}

/**
 * Reconciles all currently valid traces against live workspace file hashes.
 * Any trace anchored to a file whose hash changed (or became `"__DELETED__"`) is invalidated.
 */
export function reconcileMemTrace(
  graph: MemTraceGraph,
  liveFileHashes: Readonly<Record<string, string>>,
  iteration: number,
): MemTraceGraph {
  if (Object.keys(liveFileHashes).length === 0) return graph;
  let newlyInvalidated = 0;
  const nodes = graph.nodes.map((node) => {
    if (!node.valid) return node;
    const stalePath = findStaleAnchor(node, liveFileHashes);
    if (!stalePath) return node;
    newlyInvalidated += 1;
    return {
      ...node,
      valid: false,
      invalidatedAtIteration: iteration,
      invalidatedByPath: stalePath,
    };
  });
  return {
    nodes,
    totalRecorded: graph.totalRecorded,
    totalInvalidated: graph.totalInvalidated + newlyInvalidated,
  };
}

/** Renders valid provenance-anchored traces and explicitly flags evicted stale traces. */
export function renderMemTraceSection(graph: MemTraceGraph): string {
  const valid = graph.nodes.filter((n) => n.valid).slice(-MAX_RENDER_VALID);
  const stale = graph.nodes.filter((n) => !n.valid).slice(-MAX_RENDER_STALE);
  if (valid.length === 0 && stale.length === 0) return "";
  const lines = [
    `### Provenance Memory (MemTrace: ${valid.length} valid, ${graph.totalInvalidated} stale evicted)`,
  ];
  for (const n of valid) {
    const anchors = n.anchors.map((a) => `${a.path}@${a.hash.slice(0, 7)}`).join(", ");
    const scope = n.anchors.length > 0 ? ` [${anchors}]` : "";
    lines.push(`- [iter ${n.iteration} · ${n.kind}]${scope} ${n.summary}`);
  }
  if (stale.length > 0) {
    lines.push("- **Stale traces evicted (do NOT rely on these pre-edit facts):**");
    for (const s of stale) {
      lines.push(
        `  - ~~[iter ${s.iteration}] ${s.summary}~~ (invalidated at iter ${s.invalidatedAtIteration ?? "?"} by \`${s.invalidatedByPath ?? "edit"}\`)`,
      );
    }
  }
  return lines.join("\n");
}
