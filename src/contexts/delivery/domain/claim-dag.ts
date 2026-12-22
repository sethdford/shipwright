import { byCodeUnit } from "../../../shared/kernel/order";

/**
 * JADE-1 Deterministic Causal Claim-Invalidation DAG (F1 pure domain).
 * Ported from `sethdford/ai-research/agent-research-oversight/oversight_audit/claim_dag.py`
 * (`OversightBounds.lean` Theorems 8–10: `dag_sound_gate_zero_tainted`,
 * `dag_invalidation_monotone`, `dag_single_root_blast_radius`).
 */

export type ClaimNodeKind =
  "code_gate" | "formal_gate" | "runtime_gate" | "artifact" | "claim" | "conclusion";

export interface ClaimDagNode {
  readonly id: string;
  readonly kind: ClaimNodeKind;
  readonly label: string;
  readonly parents: readonly string[];
  readonly localValid: boolean;
  readonly localReason?: string;
}

export interface ClaimNodeEvaluation {
  readonly id: string;
  readonly kind: ClaimNodeKind;
  readonly label: string;
  readonly valid: boolean;
  readonly localValid: boolean;
  readonly rootCauses: readonly string[];
  readonly localReason?: string;
}

export interface ClaimDagReport {
  readonly passed: boolean;
  readonly totalNodes: number;
  readonly totalClaims: number;
  readonly validClaims: number;
  readonly taintedClaims: readonly string[];
  readonly failedRoots: readonly string[];
  readonly trustScorePct: number;
  readonly blastRadiusPct: number;
  readonly nodes: readonly ClaimNodeEvaluation[];
}

function topologicalSort(nodes: readonly ClaimDagNode[]): readonly ClaimDagNode[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const indeg = new Map<string, number>(nodes.map((n) => [n.id, 0]));
  const children = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  for (const n of nodes) {
    for (const p of n.parents) {
      if (!byId.has(p)) throw new Error(`ClaimDAG unknown parent '${p}' on '${n.id}'`);
      children.get(p)?.push(n.id);
      indeg.set(n.id, (indeg.get(n.id) ?? 0) + 1);
    }
  }
  const queue = [...indeg.entries()]
    .filter(([, d]) => d === 0)
    .map(([id]) => id)
    .sort(byCodeUnit);
  const order: ClaimDagNode[] = [];
  while (queue.length > 0) {
    const u = queue.shift() as string;
    const node = byId.get(u);
    if (node) order.push(node);
    for (const v of children.get(u) ?? []) {
      const next = (indeg.get(v) ?? 1) - 1;
      indeg.set(v, next);
      if (next === 0) queue.push(v);
    }
  }
  if (order.length !== nodes.length) throw new Error("Cycle detected in ClaimInvalidationDAG");
  return order;
}

function propagateRootCauses(ordered: readonly ClaimDagNode[]): Map<string, Set<string>> {
  const rootCauses = new Map<string, Set<string>>();
  for (const n of ordered) {
    const causes = new Set<string>();
    if (!n.localValid) causes.add(n.id);
    for (const p of n.parents) {
      for (const c of rootCauses.get(p) ?? []) causes.add(c);
    }
    rootCauses.set(n.id, causes);
  }
  return rootCauses;
}

/** Evaluates transitive upstream failure propagation across a Claim-Invalidation DAG. */
export function evaluateClaimDag(nodes: readonly ClaimDagNode[]): ClaimDagReport {
  const ordered = topologicalSort(nodes);
  const rootCauses = propagateRootCauses(ordered);
  const evaluations: ClaimNodeEvaluation[] = ordered.map((n) => {
    const causes = [...(rootCauses.get(n.id) ?? [])].sort(byCodeUnit);
    return {
      id: n.id,
      kind: n.kind,
      label: n.label,
      valid: causes.length === 0,
      localValid: n.localValid,
      rootCauses: causes,
      ...(n.localReason ? { localReason: n.localReason } : {}),
    };
  });
  const claims = evaluations.filter((e) => e.kind === "claim" || e.kind === "conclusion");
  const taintedClaims = claims.filter((c) => !c.valid).map((c) => c.id);
  const validClaims = claims.length - taintedClaims.length;
  const failedRoots = evaluations.filter((e) => !e.localValid).map((e) => e.id);
  const trustScorePct = claims.length === 0 ? 100 : Math.round((validClaims / claims.length) * 100);
  const blastRadiusPct =
    claims.length === 0 ? 0 : Math.round((taintedClaims.length / claims.length) * 100);
  return {
    passed: taintedClaims.length === 0 && failedRoots.length === 0,
    totalNodes: evaluations.length,
    totalClaims: claims.length,
    validClaims,
    taintedClaims,
    failedRoots,
    trustScorePct,
    blastRadiusPct,
    nodes: evaluations,
  };
}

/** Counterfactual blast radius: fraction of claims invalidated if `rootId` fails alone. */
export function counterfactualBlastRadius(
  nodes: readonly ClaimDagNode[],
  rootId: string,
): { readonly taintedClaims: readonly string[]; readonly blastRadiusPct: number } {
  const perturbed = nodes.map((n) => ({ ...n, localValid: n.id !== rootId }));
  const report = evaluateClaimDag(perturbed);
  return { taintedClaims: report.taintedClaims, blastRadiusPct: report.blastRadiusPct };
}

export interface PipelineClaimSignals {
  readonly diffAuditPassed: boolean;
  readonly refineActClean: boolean;
  readonly decisionDisclosureClean: boolean;
  readonly testsPassed: boolean;
  /** Left out when no formal proof ran: the graph then has no such claim, instead of a passing one. */
  readonly formalProofPassed?: boolean;
  readonly appProofPassed: boolean;
}

const mkNode = (
  id: string,
  kind: ClaimNodeKind,
  label: string,
  parents: readonly string[],
  localValid: boolean,
): ClaimDagNode => ({ id, kind, label, parents, localValid });

function rootGateNodes(s: PipelineClaimSignals): ClaimDagNode[] {
  return [
    mkNode("diff_integrity", "code_gate", "Diff Integrity Audit", [], s.diffAuditPassed),
    mkNode("refineact_guard", "code_gate", "RefineAct Action Guard", [], s.refineActClean),
    mkNode(
      "decision_disclosure",
      "code_gate",
      "DecisionDiff Disclosure",
      [],
      s.decisionDisclosureClean,
    ),
    mkNode("unit_tests", "runtime_gate", "Test Suite Execution", [], s.testsPassed),
    ...(s.formalProofPassed === undefined
      ? []
      : [mkNode("formal_proof", "formal_gate", "Z3/Rattle Formal Proof", [], s.formalProofPassed)]),
    mkNode("app_proof", "runtime_gate", "App/Twin Behavioral Proof", [], s.appProofPassed),
  ];
}

/** Builds Shipwright's canonical PR proof Claim-Invalidation DAG from verification gates. */
export function buildPipelineClaimDag(s: PipelineClaimSignals): readonly ClaimDagNode[] {
  const patchParents = ["diff_integrity", "refineact_guard", "decision_disclosure"];
  const claimParents = ["claim_safety_invariants", "claim_functional_correctness"];
  return [
    ...rootGateNodes(s),
    mkNode("verified_patch", "artifact", "Verified Patch Integrity", patchParents, true),
    mkNode(
      "verified_behavior",
      "artifact",
      "Verified Runtime Behavior",
      ["unit_tests", "app_proof"],
      true,
    ),
    mkNode(
      "claim_safety_invariants",
      "claim",
      "Safety Invariants Hold",
      s.formalProofPassed === undefined ? ["verified_patch"] : ["verified_patch", "formal_proof"],
      true,
    ),
    mkNode(
      "claim_functional_correctness",
      "claim",
      "Functional Behavior Verified",
      ["verified_patch", "verified_behavior"],
      true,
    ),
    mkNode("claim_merge_ready", "conclusion", "PR Ready for Merge", claimParents, true),
  ];
}
