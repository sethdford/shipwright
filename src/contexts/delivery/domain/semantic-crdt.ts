/**
 * Pillar 3b (v12.0, ADR-0037): Symbol-Addressed Semantic AST-CRDT Shared Workspace.
 *
 * Grounded in: arXiv:2608.23740 (Aug 2026) — "Concurrent Multi-Agent Coding in a CRDT-Backed
 * Shared Workspace" + CodeCRDT (EuroSys 2025).
 *
 * Pure F1: tracks concurrent multi-agent edits at the AST-symbol level with causal vector clocks,
 * merges causally ordered operations deterministically, broadcasts live `ContractDelta` updates
 * to subscribed peer agents, and raises immediate semantic conflict alerts when concurrent agents
 * mutate the same symbol's signature/invariant or when a caller depends on a changed signature.
 */

export type VectorClock = Readonly<Record<string, number>>;

export type SymbolOpKind = "signature" | "body" | "invariant" | "delete";

export interface SymbolEditOp {
  readonly opId: string;
  readonly agentId: string;
  readonly symbolId: string; // e.g. "src/auth.ts#verifyToken"
  readonly kind: SymbolOpKind;
  readonly payload: string;
  readonly dependsOnSymbols?: readonly string[];
  readonly clock: VectorClock;
}

export interface SemanticCrdtConflict {
  readonly kind:
    | "CONCURRENT_SIGNATURE_CLASH"
    | "CONCURRENT_INVARIANT_CLASH"
    | "CONTRACT_DRIFT_DEPENDENCY"
    | "DELETE_VS_MODIFY";
  readonly symbolId: string;
  readonly agents: readonly string[];
  readonly detail: string;
}

export interface ContractDelta {
  readonly symbolId: string;
  readonly fromAgent: string;
  readonly notifyAgents: readonly string[];
  readonly newSignature: string;
}

export interface SymbolWorkspaceMergeReport {
  readonly schema: "ast-crdt-1";
  readonly clean: boolean;
  readonly mergedClock: VectorClock;
  readonly liveSymbols: Readonly<
    Record<string, { readonly signature?: string; readonly body?: string }>
  >;
  readonly contractDeltas: readonly ContractDelta[];
  readonly conflicts: readonly SemanticCrdtConflict[];
}

export function happensBefore(a: VectorClock, b: VectorClock): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  let strictlyLess = false;
  for (const k of keys) {
    const va = a[k] ?? 0;
    const vb = b[k] ?? 0;
    if (va > vb) return false;
    if (va < vb) strictlyLess = true;
  }
  return strictlyLess;
}

const happensAfter = (later: VectorClock, earlier: VectorClock) => happensBefore(earlier, later);

export function areConcurrent(a: VectorClock, b: VectorClock): boolean {
  const ordered = happensBefore(a, b) || happensAfter(a, b);
  return !ordered && JSON.stringify(a) !== JSON.stringify(b);
}

export function mergeVectorClocks(clocks: readonly VectorClock[]): VectorClock {
  const merged: Record<string, number> = {};
  for (const c of clocks) {
    for (const [k, v] of Object.entries(c)) {
      merged[k] = Math.max(merged[k] ?? 0, v);
    }
  }
  return merged;
}

function detectPairwiseSymbolConflict(
  a: SymbolEditOp,
  b: SymbolEditOp,
): SemanticCrdtConflict | null {
  if (a.symbolId !== b.symbolId || a.agentId === b.agentId) return null;
  if (!areConcurrent(a.clock, b.clock)) return null;
  if (a.kind === "delete" || b.kind === "delete") {
    return {
      kind: "DELETE_VS_MODIFY",
      symbolId: a.symbolId,
      agents: [a.agentId, b.agentId],
      detail: `Concurrent delete vs modify on ${a.symbolId} between ${a.agentId} and ${b.agentId}.`,
    };
  }
  if (a.kind === "signature" && b.kind === "signature" && a.payload !== b.payload) {
    return {
      kind: "CONCURRENT_SIGNATURE_CLASH",
      symbolId: a.symbolId,
      agents: [a.agentId, b.agentId],
      detail: `Divergent concurrent signatures on ${a.symbolId}: '${a.payload}' vs '${b.payload}'.`,
    };
  }
  if (a.kind === "invariant" && b.kind === "invariant" && a.payload !== b.payload) {
    return {
      kind: "CONCURRENT_INVARIANT_CLASH",
      symbolId: a.symbolId,
      agents: [a.agentId, b.agentId],
      detail: `Concurrent invariant clash on ${a.symbolId} between ${a.agentId} and ${b.agentId}.`,
    };
  }
  return null;
}

function detectCrossSymbolContractDrift(ops: readonly SymbolEditOp[]): {
  readonly conflicts: SemanticCrdtConflict[];
  readonly deltas: ContractDelta[];
} {
  const conflicts: SemanticCrdtConflict[] = [];
  const deltas: ContractDelta[] = [];
  const sigOps = ops.filter((o) => o.kind === "signature" || o.kind === "delete");

  for (const sig of sigOps) {
    const subscribers = new Set<string>();
    for (const peer of ops) {
      if (peer.agentId === sig.agentId) continue;
      if (!peer.dependsOnSymbols?.includes(sig.symbolId)) continue;
      subscribers.add(peer.agentId);
      if (areConcurrent(sig.clock, peer.clock)) {
        conflicts.push({
          kind: "CONTRACT_DRIFT_DEPENDENCY",
          symbolId: sig.symbolId,
          agents: [sig.agentId, peer.agentId],
          detail: `${peer.agentId} (${peer.symbolId}) depended on ${sig.symbolId} concurrently modified by ${sig.agentId}.`,
        });
      }
    }
    if (subscribers.size > 0 && sig.kind === "signature") {
      deltas.push({
        symbolId: sig.symbolId,
        fromAgent: sig.agentId,
        notifyAgents: [...subscribers],
        newSignature: sig.payload,
      });
    }
  }
  return { conflicts, deltas };
}

function applyOrderedOps(
  ops: readonly SymbolEditOp[],
): Readonly<Record<string, { readonly signature?: string; readonly body?: string }>> {
  const liveSymbols: Record<string, { signature?: string; body?: string }> = {};
  const deleted = new Set<string>();
  const ordered = [...ops].sort((a, b) => {
    if (happensBefore(a.clock, b.clock)) return -1;
    if (happensBefore(b.clock, a.clock)) return 1;
    return a.opId.localeCompare(b.opId);
  });
  for (const op of ordered) {
    if (op.kind === "delete") {
      deleted.add(op.symbolId);
      delete liveSymbols[op.symbolId];
      continue;
    }
    if (deleted.has(op.symbolId)) continue;
    const entry = liveSymbols[op.symbolId] ?? {};
    if (op.kind === "signature") entry.signature = op.payload;
    if (op.kind === "body") entry.body = op.payload;
    liveSymbols[op.symbolId] = entry;
  }
  return liveSymbols;
}

/**
 * Deterministically merges concurrent symbol-addressed AST operations across multiple agents,
 * returning live contract-delta broadcasts and immediate semantic conflict findings.
 */
export function mergeSymbolWorkspaces(ops: readonly SymbolEditOp[]): SymbolWorkspaceMergeReport {
  const conflicts: SemanticCrdtConflict[] = [];
  for (let i = 0; i < ops.length; i++) {
    for (let j = i + 1; j < ops.length; j++) {
      const a = ops[i];
      const b = ops[j];
      if (!a || !b) continue;
      const c = detectPairwiseSymbolConflict(a, b);
      if (c) conflicts.push(c);
    }
  }
  const cross = detectCrossSymbolContractDrift(ops);
  conflicts.push(...cross.conflicts);
  return {
    schema: "ast-crdt-1",
    clean: conflicts.length === 0,
    mergedClock: mergeVectorClocks(ops.map((o) => o.clock)),
    liveSymbols: applyOrderedOps(ops),
    contractDeltas: cross.deltas,
    conflicts,
  };
}
