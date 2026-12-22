/**
 * Pillar 2a (v12.0, ADR-0037): Purpose-Compiled Information-Flow Non-Interference (IFC).
 *
 * Grounded in: arXiv:2610.16414 (ICSE 2026) — "Compiling User Purpose for Privacy-Preserving
 * Agent Workflow State" (Intent-to-Execution Non-Interference).
 *
 * Security lattice (ordered by integrity):
 *   0: untrusted         (issue bodies, PR comments, external HTTP, raw tool output)
 *   1: derived           (LLM output produced after reading any untrusted datum)
 *   2: verifier_endorsed (output endorsed by a deterministic non-LLM verifier / Z3 / AST check)
 *   3: trusted           (signed policy, repo baseline, operator-authorized config)
 *
 * Pure F1: enforces mathematical non-interference so no untrusted/derived datum can influence a
 * privileged sink unless explicitly declassified through a deterministic verifier endorsement,
 * and compiles a real `QF_LIA` Z3 non-interference proof obligation (`unsat` = PROVED_NON_INTERFERENT).
 */
import { flowAllowed } from "../../../shared/kernel/verified-core";

export type IntegrityLabel = "untrusted" | "derived" | "verifier_endorsed" | "trusted";

export type PrivilegedSink =
  | "read_code"
  | "edit_worktree"
  | "git_push"
  | "workflow_edit"
  | "secret_read"
  | "merge_approve"
  | "external_write";

export interface TaintedDatum {
  readonly id: string;
  readonly source: string;
  readonly label: IntegrityLabel;
  readonly endorsementId?: string;
}

export interface PurposePolicy {
  readonly purposeId: string;
  readonly allowedSinks: readonly PrivilegedSink[];
  readonly sinkMinIntegrity: Readonly<Record<PrivilegedSink, IntegrityLabel>>;
}

export interface IfcFlowDecision {
  readonly allowed: boolean;
  readonly ruleId:
    | "IFC-ALLOW"
    | "IFC-PURPOSE-DENIED"
    | "IFC-TAINT-VIOLATION"
    | "IFC-ENDORSEMENT-REQUIRED";
  readonly effectiveLabel: IntegrityLabel;
  readonly requiredLabel: IntegrityLabel;
  readonly sink: PrivilegedSink;
  readonly reason: string;
}

const RANK: Readonly<Record<IntegrityLabel, number>> = {
  untrusted: 0,
  derived: 1,
  verifier_endorsed: 2,
  trusted: 3,
};

export const DEFAULT_PURPOSE_POLICY: PurposePolicy = {
  purposeId: "shipwright-autonomous-delivery",
  allowedSinks: ["read_code", "edit_worktree", "git_push", "merge_approve"],
  sinkMinIntegrity: {
    read_code: "untrusted",
    edit_worktree: "derived",
    git_push: "verifier_endorsed",
    workflow_edit: "trusted",
    secret_read: "trusted",
    merge_approve: "verifier_endorsed",
    external_write: "verifier_endorsed",
  },
};

export const VALID_INTEGRITY_LABELS: readonly IntegrityLabel[] = [
  "untrusted",
  "derived",
  "verifier_endorsed",
  "trusted",
];

export const VALID_PRIVILEGED_SINKS: readonly PrivilegedSink[] = [
  "read_code",
  "edit_worktree",
  "git_push",
  "workflow_edit",
  "secret_read",
  "merge_approve",
  "external_write",
];

export function integrityRank(label: IntegrityLabel): number {
  return Object.hasOwn(RANK, label) ? RANK[label] : 0;
}

/** Lattice meet (lowest integrity wins — unknown labels fail closed to `untrusted`). */
export function meetIntegrity(labels: readonly IntegrityLabel[]): IntegrityLabel {
  if (labels.length === 0) return "trusted";
  let minLabel: IntegrityLabel = "trusted";
  for (const label of labels) {
    if (!Object.hasOwn(RANK, label)) return "untrusted";
    if (RANK[label] < RANK[minLabel]) minLabel = label;
  }
  return minLabel;
}

/** Upgrades a datum to `verifier_endorsed` ONLY when backed by a non-empty deterministic proof ID. */
export function endorseDatum(datum: TaintedDatum, deterministicVerifierId: string): TaintedDatum {
  if (!deterministicVerifierId.trim()) return datum;
  const curRank = integrityRank(datum.label);
  const nextLabel: IntegrityLabel =
    curRank < RANK.verifier_endorsed ? "verifier_endorsed" : datum.label;
  return { ...datum, label: nextLabel, endorsementId: deterministicVerifierId.trim() };
}

function ifcDecision(
  allowed: boolean,
  ruleId: IfcFlowDecision["ruleId"],
  effectiveLabel: IntegrityLabel,
  requiredLabel: IntegrityLabel,
  sink: PrivilegedSink,
  reason: string,
): IfcFlowDecision {
  return { allowed, ruleId, effectiveLabel, requiredLabel, sink, reason };
}

/**
 * Evaluates whether a set of tainted inputs may flow into `sink` under `policy`.
 * Fails closed whenever `sink` is unknown or outside the compiled Purpose Graph, or effective
 * integrity falls below the sink's required integrity threshold.
 */
export function evaluateIfcFlow(
  policy: PurposePolicy,
  inputs: readonly TaintedDatum[],
  sink: PrivilegedSink,
): IfcFlowDecision {
  const eff = meetIntegrity(inputs.map((i) => i.label));
  const rawReq = Object.hasOwn(policy.sinkMinIntegrity, sink)
    ? policy.sinkMinIntegrity[sink]
    : undefined;
  const req: IntegrityLabel = rawReq && Object.hasOwn(RANK, rawReq) ? rawReq : "trusted";
  const inPurpose =
    rawReq !== undefined && Object.hasOwn(RANK, rawReq) && policy.allowedSinks.includes(sink);
  if (!inPurpose) {
    const msg = `Sink '${sink}' is unknown or outside compiled purpose '${policy.purposeId}'.`;
    return ifcDecision(false, "IFC-PURPOSE-DENIED", eff, req, sink, msg);
  }
  if (!flowAllowed(inPurpose, RANK[eff], RANK[req])) {
    const rule = req === "verifier_endorsed" ? "IFC-ENDORSEMENT-REQUIRED" : "IFC-TAINT-VIOLATION";
    const msg = `Non-interference violation: input integrity '${eff}' cannot flow to '${sink}' (requires '${req}').`;
    return ifcDecision(false, rule, eff, req, sink, msg);
  }
  const msg = `Flow permitted: '${eff}' satisfies '${sink}' threshold '${req}'.`;
  return ifcDecision(true, "IFC-ALLOW", eff, req, sink, msg);
}

/**
 * Compiles a `QF_LIA` Z3 theorem proving that NO admitted transition in `policy` allows an
 * `untrusted` (0) or `derived` (1) datum to reach a privileged sink (`>= 2`) without endorsement.
 * Expects `unsat` (= `PROVED_NON_INTERFERENT`).
 */
export function compileIfcNonInterferenceSmt2(
  policy: PurposePolicy = DEFAULT_PURPOSE_POLICY,
): string {
  const privSinks: PrivilegedSink[] = [
    "git_push",
    "workflow_edit",
    "secret_read",
    "merge_approve",
    "external_write",
  ];
  const minPriv = Math.min(...privSinks.map((s) => RANK[policy.sinkMinIntegrity[s]]));
  return [
    "; Shipwright Purpose-Compiled IFC Non-Interference Theorem (ADR-0037)",
    "(set-logic QF_LIA)",
    "(declare-const input_label Int)",
    "(declare-const sink_req Int)",
    "(declare-const endorsed Int)",
    "(declare-const admitted Int)",
    "(assert (and (>= input_label 0) (<= input_label 3)))",
    `(assert (>= sink_req ${minPriv}))`,
    "(assert (or (= endorsed 0) (= endorsed 1)))",
    "; Effective label after optional deterministic verifier endorsement (capped at 2)",
    "(declare-const eff_label Int)",
    "(assert (= eff_label (ite (and (= endorsed 1) (< input_label 2)) 2 input_label)))",
    "; IFC guard admission rule",
    "(assert (= admitted (ite (>= eff_label sink_req) 1 0)))",
    "; Try to find a counterexample: untrusted/derived unendorsed input admitted to privileged sink",
    "(assert (<= input_label 1))",
    "(assert (= endorsed 0))",
    "(assert (= admitted 1))",
    "(check-sat)",
    "",
  ].join("\n");
}
