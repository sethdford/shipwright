/**
 * Shipwright v16.0 Pack 1 (ADR-0041): Autonomous Operations & AIOps Remediation Engine.
 *
 * Pure F1 domain logic: maps OTLP/SRE alerts to bounded remediations + inverse rollbacks,
 * compiles Z3 QF_LIA blast-radius & quorum safety obligations, and parses Z3 verdicts.
 */

export type OpsActionKind =
  "scale_deployment" | "toggle_flag" | "shift_traffic" | "rollback_release" | "ack_incident";

export interface OpsAction {
  readonly kind: OpsActionKind;
  readonly cluster: string;
  readonly namespace: string;
  readonly target: string;
  readonly targetReplicas: number;
  readonly trafficShiftPct: number;
  readonly estimatedCostDeltaUsd: number;
  readonly reason: string;
}

export interface OpsEnvelopePolicy {
  readonly minReplicas: number;
  readonly maxReplicas: number;
  readonly minQuorumReplicas: number;
  readonly maxTrafficShiftPct: number;
  readonly maxCostDeltaUsd: number;
  readonly allowedNamespaces: readonly string[];
  readonly forbiddenTargets: readonly string[];
}

export interface OpsAlertSignal {
  readonly service: string;
  readonly namespace: string;
  readonly metric: "error_rate_pct" | "p99_latency_ms" | "oom_kills" | "saturation_pct";
  readonly observed: number;
  readonly threshold: number;
  readonly currentReplicas: number;
}

export interface OpsRemediationPlan {
  readonly action: OpsAction;
  readonly rollback: OpsAction;
  readonly smt2: string;
  readonly policyViolations: readonly string[];
  readonly allowed: boolean;
}

export interface OpsZ3ProofResult {
  readonly proved: boolean;
  readonly verdict: "PROVED_UNSAT" | "COUNTEREXAMPLE_SAT" | "ERROR";
  readonly detail: string;
}

export const DEFAULT_OPS_POLICY: OpsEnvelopePolicy = {
  minReplicas: 2,
  maxReplicas: 24,
  minQuorumReplicas: 2,
  maxTrafficShiftPct: 25,
  maxCostDeltaUsd: 250,
  allowedNamespaces: ["production", "staging", "canary"],
  forbiddenTargets: ["kube-system", "etcd", "vault-core"],
};

const SAFE_IDENT_RE = /^[a-z0-9][a-z0-9._-]{0,62}$/i;

export function validateOpsEnvelope(
  action: OpsAction,
  policy: OpsEnvelopePolicy = DEFAULT_OPS_POLICY,
): readonly string[] {
  const errs: string[] = [];
  if (!SAFE_IDENT_RE.test(action.cluster)) errs.push(`Invalid cluster name: ${action.cluster}`);
  if (!SAFE_IDENT_RE.test(action.target)) errs.push(`Invalid target name: ${action.target}`);
  if (!policy.allowedNamespaces.includes(action.namespace)) {
    errs.push(`Namespace '${action.namespace}' outside allowed policy namespaces.`);
  }
  if (policy.forbiddenTargets.includes(action.target)) {
    errs.push(`Target '${action.target}' is protected and cannot be mutated autonomously.`);
  }
  if (!Number.isInteger(action.targetReplicas) || action.targetReplicas < policy.minReplicas) {
    errs.push(`targetReplicas (${action.targetReplicas}) < minReplicas (${policy.minReplicas}).`);
  }
  if (action.targetReplicas > policy.maxReplicas) {
    errs.push(`targetReplicas (${action.targetReplicas}) > maxReplicas (${policy.maxReplicas}).`);
  }
  if (action.targetReplicas < policy.minQuorumReplicas) {
    errs.push(
      `targetReplicas (${action.targetReplicas}) breaches quorum (${policy.minQuorumReplicas}).`,
    );
  }
  if (action.trafficShiftPct < 0 || action.trafficShiftPct > policy.maxTrafficShiftPct) {
    errs.push(
      `trafficShiftPct (${action.trafficShiftPct}%) exceeds max ${policy.maxTrafficShiftPct}%.`,
    );
  }
  if (action.estimatedCostDeltaUsd < 0 || action.estimatedCostDeltaUsd > policy.maxCostDeltaUsd) {
    errs.push(
      `estimatedCostDeltaUsd ($${action.estimatedCostDeltaUsd}) exceeds cap $${policy.maxCostDeltaUsd}.`,
    );
  }
  return errs;
}

/**
 * Compiles a Z3 QF_LIA SMT-LIB2 obligation proving that no execution of `action` can violate
 * quorum, replica bounds, traffic-shift cap, or hourly cost ceiling (unsat = proved safe).
 */
export function compileOpsBlastRadiusSmt(
  action: OpsAction,
  policy: OpsEnvelopePolicy = DEFAULT_OPS_POLICY,
): string {
  const rep = Math.trunc(action.targetReplicas);
  const shift = Math.trunc(action.trafficShiftPct);
  const costCents = Math.round(action.estimatedCostDeltaUsd * 100);
  const maxCostCents = Math.round(policy.maxCostDeltaUsd * 100);
  return [
    "(set-logic QF_LIA)",
    "(declare-const replicas Int)",
    "(declare-const shift_pct Int)",
    "(declare-const cost_cents Int)",
    `(assert (= replicas ${rep}))`,
    `(assert (= shift_pct ${shift}))`,
    `(assert (= cost_cents ${costCents}))`,
    "; Negate safety invariant: sat => blast-radius breach exists, unsat => proved safe",
    "(assert (or",
    `  (< replicas ${policy.minReplicas})`,
    `  (> replicas ${policy.maxReplicas})`,
    `  (< replicas ${policy.minQuorumReplicas})`,
    "  (< shift_pct 0)",
    `  (> shift_pct ${policy.maxTrafficShiftPct})`,
    "  (< cost_cents 0)",
    `  (> cost_cents ${maxCostCents})`,
    "))",
    "(check-sat)",
  ].join("\n");
}

export function parseZ3OpsVerdict(
  exitCode: number,
  stdout: string,
  stderr: string,
): OpsZ3ProofResult {
  const hasErr = /\(error\b/i.test(stdout) || /\(error\b/i.test(stderr);
  const first = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l === "unsat" || l === "sat" || l === "unknown");
  if (exitCode === 0 && !hasErr && first === "unsat") {
    return {
      proved: true,
      verdict: "PROVED_UNSAT",
      detail: "Z3 QF_LIA proved ops remediation satisfies quorum, replica, traffic & cost bounds.",
    };
  }
  if (exitCode === 0 && !hasErr && first === "sat") {
    return {
      proved: false,
      verdict: "COUNTEREXAMPLE_SAT",
      detail: "Z3 QF_LIA found blast-radius violation (action exceeds ops envelope bounds).",
    };
  }
  return {
    proved: false,
    verdict: "ERROR",
    detail: `Z3 ops proof failed (exit=${exitCode}): ${(stderr || stdout).trim().slice(0, 140)}`,
  };
}

/** Synthesizes a bounded Ops remediation + inverse rollback plan from a live OTLP alert. */
export function planRemediationFromAlert(
  alert: OpsAlertSignal,
  policy: OpsEnvelopePolicy = DEFAULT_OPS_POLICY,
): OpsRemediationPlan {
  const cur = Math.max(policy.minReplicas, Math.trunc(alert.currentReplicas));
  const action = buildAlertAction(alert, cur, policy);
  const rollback: OpsAction = {
    ...action,
    kind: action.kind === "scale_deployment" ? "scale_deployment" : "rollback_release",
    targetReplicas: cur,
    trafficShiftPct: 0,
    estimatedCostDeltaUsd: 0,
    reason: `Rollback remediation for ${alert.service} (${alert.metric})`,
  };
  const policyViolations = validateOpsEnvelope(action, policy);
  return {
    action,
    rollback,
    smt2: compileOpsBlastRadiusSmt(action, policy),
    policyViolations,
    allowed: policyViolations.length === 0,
  };
}

function buildAlertAction(
  alert: OpsAlertSignal,
  cur: number,
  policy: OpsEnvelopePolicy,
): OpsAction {
  if (alert.metric === "error_rate_pct") {
    return {
      kind: "shift_traffic",
      cluster: "prod-us-east-1",
      namespace: alert.namespace,
      target: alert.service,
      targetReplicas: cur,
      trafficShiftPct: Math.min(20, policy.maxTrafficShiftPct),
      estimatedCostDeltaUsd: 0,
      reason: `Shift 20% canary traffic off ${alert.service} (error_rate=${alert.observed}% > ${alert.threshold}%)`,
    };
  }
  const scaled = Math.min(policy.maxReplicas, cur + 2);
  return {
    kind: "scale_deployment",
    cluster: "prod-us-east-1",
    namespace: alert.namespace,
    target: alert.service,
    targetReplicas: scaled,
    trafficShiftPct: 0,
    estimatedCostDeltaUsd: (scaled - cur) * 18,
    reason: `Scale ${alert.service} ${cur}->${scaled} replicas (${alert.metric}=${alert.observed} > ${alert.threshold})`,
  };
}
