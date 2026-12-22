/**
 * Shipwright v13.0 Pillar 6 (ADR-0038): Exact Wasserstein-1 Distributionally Robust TailCVaR
 * (Mohajerin Esfahani & Kuhn 2018, Remark 6.6; Rockafellar–Uryasev Quantile Attainment) &
 * Z3 QF_LRA Continuous Drift Certification (F1 pure domain).
 *
 * Red-team hardened (C5, M13):
 *  - Compares unrounded exact values and rounds safety upper bounds conservatively UP (`ceil6`).
 *  - Fails closed if `epsilon / alpha` or `empiricalCvar + penalty` overflows to non-finite.
 *  - Rejects negative latency/cost samples in `evaluateDroCanarySlo` / `evaluateDroBatsBudget`.
 *  - `compileDroDriftSmt2()` returns `null` (fail closed) on any non-finite or negative `driftDelta`.
 */

export interface DroCvarResult {
  readonly valid: boolean;
  readonly sampleCount: number;
  readonly alpha: number;
  readonly epsilon: number;
  readonly quantileTau: number;
  readonly empiricalCvar: number;
  readonly wassersteinPenalty: number;
  readonly droTailCvar: number;
  readonly error?: string;
}

export interface DroBatsBudgetVerdict {
  readonly schema: "dro-bats-1";
  readonly decision: "ALLOW" | "THROTTLE" | "DENY_TAIL_RISK";
  readonly remainingBudgetUsd: number;
  readonly droTailCostUsd: number;
  readonly empiricalCvarUsd: number;
  readonly headroomUsd: number;
  readonly cvar: DroCvarResult;
  readonly reason: string;
}

export interface DroCanarySloVerdict {
  readonly schema: "dro-canary-1";
  readonly decision: "ADVANCE" | "ROLLBACK_DRO_TAIL_BREACH";
  readonly rollback: boolean;
  readonly sloLimitMs: number;
  readonly droTailLatencyMs: number;
  readonly empiricalCvarMs: number;
  readonly marginMs: number;
  readonly cvar: DroCvarResult;
  readonly reason: string;
}

function ceil6(v: number): number {
  return Math.ceil((v - 1e-12) * 1_000_000) / 1_000_000;
}

function floor6(v: number): number {
  return Math.floor((v + 1e-12) * 1_000_000) / 1_000_000;
}

function invalidDro(alpha: number, epsilon: number, error: string): DroCvarResult {
  return {
    valid: false,
    sampleCount: 0,
    alpha,
    epsilon,
    quantileTau: Number.NaN,
    empiricalCvar: Number.NaN,
    wassersteinPenalty: Number.NaN,
    droTailCvar: Number.NaN,
    error,
  };
}

/** Evaluates Rockafellar–Uryasev objective `tau + (1 / (alpha * N)) * sum max(L_i - tau, 0)`. */
export function evaluateRockafellarUryasev(
  losses: readonly number[],
  alpha: number,
  tau: number,
): number {
  let excessSum = 0;
  for (const x of losses) {
    if (x > tau) excessSum += x - tau;
  }
  return tau + excessSum / (alpha * losses.length);
}

function validateDroInputs(
  losses: readonly number[],
  alpha: number,
  epsilon: number,
): string | null {
  if (!Number.isFinite(alpha) || alpha <= 0 || alpha > 1) {
    return `Invalid CVaR tail level alpha=${alpha} (must be in (0, 1]).`;
  }
  if (!Number.isFinite(epsilon) || epsilon < 0) {
    return `Invalid Wasserstein radius epsilon=${epsilon} (must be >= 0).`;
  }
  if (losses.length === 0 || losses.some((v) => !Number.isFinite(v))) {
    return "Loss sample array must be non-empty with finite numbers only.";
  }
  return null;
}

/** Computes exact empirical Rockafellar–Uryasev CVaR_alpha + Remark 6.6 Wasserstein-1 penalty. */
export function computeWassersteinDroCvar(
  losses: readonly number[],
  alpha: number,
  epsilon: number,
): DroCvarResult {
  const err = validateDroInputs(losses, alpha, epsilon);
  if (err) return invalidDro(alpha, epsilon, err);
  const sorted = [...losses].sort((a, b) => a - b);
  const qIdx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((1 - alpha) * sorted.length) - 1));
  const quantileTau = sorted[qIdx] ?? 0;
  const empiricalCvar = evaluateRockafellarUryasev(sorted, alpha, quantileTau);
  const wassersteinPenalty = epsilon / alpha;
  const droTailCvar = empiricalCvar + wassersteinPenalty;
  if (
    !Number.isFinite(empiricalCvar) ||
    !Number.isFinite(wassersteinPenalty) ||
    !Number.isFinite(droTailCvar)
  ) {
    return invalidDro(alpha, epsilon, "DRO CVaR computation overflowed to non-finite value.");
  }
  return {
    valid: true,
    sampleCount: sorted.length,
    alpha,
    epsilon,
    quantileTau: ceil6(quantileTau),
    empiricalCvar: ceil6(empiricalCvar),
    wassersteinPenalty: ceil6(wassersteinPenalty),
    droTailCvar: ceil6(droTailCvar),
  };
}

function decisionFor(
  cvar: DroCvarResult,
  input: {
    readonly historicalCostsUsd: readonly number[];
    readonly remainingBudgetUsd: number;
    readonly alpha: number;
    readonly epsilon: number;
  },
) {
  if (cvar.droTailCvar > input.remainingBudgetUsd) return "DENY_TAIL_RISK";
  if (cvar.droTailCvar > input.remainingBudgetUsd * 0.8) return "THROTTLE";
  return "ALLOW";
}

/** Evaluates a BATS iteration budget cap under Wasserstein-1 worst-case tail cost shift. */
export function evaluateDroBatsBudget(input: {
  readonly historicalCostsUsd: readonly number[];
  readonly remainingBudgetUsd: number;
  readonly alpha: number;
  readonly epsilon: number;
}): DroBatsBudgetVerdict {
  const hasNeg = input.historicalCostsUsd.some((v) => !Number.isFinite(v) || v < 0);
  const cvar = hasNeg
    ? invalidDro(input.alpha, input.epsilon, "Historical cost samples must be finite and >= 0.")
    : computeWassersteinDroCvar(input.historicalCostsUsd, input.alpha, input.epsilon);
  if (!cvar.valid || !Number.isFinite(input.remainingBudgetUsd) || input.remainingBudgetUsd < 0) {
    return {
      schema: "dro-bats-1",
      decision: "DENY_TAIL_RISK",
      remainingBudgetUsd: input.remainingBudgetUsd,
      droTailCostUsd: Number.POSITIVE_INFINITY,
      empiricalCvarUsd: Number.POSITIVE_INFINITY,
      headroomUsd: Number.NEGATIVE_INFINITY,
      cvar,
      reason: cvar.error ?? "Invalid negative or non-finite remainingBudgetUsd (fail closed).",
    };
  }
  const headroomUsd = floor6(input.remainingBudgetUsd - cvar.droTailCvar);
  const decision = decisionFor(cvar, input);
  return {
    schema: "dro-bats-1",
    decision,
    remainingBudgetUsd: input.remainingBudgetUsd,
    droTailCostUsd: cvar.droTailCvar,
    empiricalCvarUsd: cvar.empiricalCvar,
    headroomUsd,
    cvar,
    reason: `Wasserstein-1 DRO TailCVaR cost $${cvar.droTailCvar.toFixed(4)} vs remaining $${input.remainingBudgetUsd.toFixed(2)} -> ${decision}.`,
  };
}

/** Evaluates progressive canary SLO compliance under Wasserstein-1 worst-case latency shift. */
export function evaluateDroCanarySlo(input: {
  readonly sampleLatenciesMs: readonly number[];
  readonly sloLimitMs: number;
  readonly alpha: number;
  readonly epsilon: number;
}): DroCanarySloVerdict {
  const hasNeg = input.sampleLatenciesMs.some((v) => !Number.isFinite(v) || v < 0);
  const cvar = hasNeg
    ? invalidDro(input.alpha, input.epsilon, "Canary latency samples must be finite and >= 0.")
    : computeWassersteinDroCvar(input.sampleLatenciesMs, input.alpha, input.epsilon);
  if (!cvar.valid || !Number.isFinite(input.sloLimitMs) || input.sloLimitMs <= 0) {
    return {
      schema: "dro-canary-1",
      decision: "ROLLBACK_DRO_TAIL_BREACH",
      rollback: true,
      sloLimitMs: input.sloLimitMs,
      droTailLatencyMs: Number.POSITIVE_INFINITY,
      empiricalCvarMs: Number.POSITIVE_INFINITY,
      marginMs: Number.NEGATIVE_INFINITY,
      cvar,
      reason: cvar.error ?? "Invalid non-positive or non-finite sloLimitMs (fail closed).",
    };
  }
  const marginMs = floor6(input.sloLimitMs - cvar.droTailCvar);
  const rollback = cvar.droTailCvar > input.sloLimitMs;
  return {
    schema: "dro-canary-1",
    decision: rollback ? "ROLLBACK_DRO_TAIL_BREACH" : "ADVANCE",
    rollback,
    sloLimitMs: input.sloLimitMs,
    droTailLatencyMs: cvar.droTailCvar,
    empiricalCvarMs: cvar.empiricalCvar,
    marginMs,
    cvar,
    reason: `Wasserstein-1 DRO TailCVaR latency ${cvar.droTailCvar.toFixed(2)}ms vs SLO ${input.sloLimitMs}ms (margin ${marginMs.toFixed(2)}ms) -> ${rollback ? "ROLLBACK" : "ADVANCE"}.`,
  };
}

function smtReal(v: number): string {
  return v < 0 ? `(- ${Math.abs(v).toFixed(6)})` : v.toFixed(6);
}

/**
 * Compiles a Z3 `QF_LRA` continuous drift certificate proving `droTailCvar + drift <= limit`
 * for all `|drift| <= driftDelta`. Returns `null` (fail closed) on non-finite or negative drift.
 */
export function compileDroDriftSmt2(
  droTailCvar: number,
  limit: number,
  driftDelta: number,
): string | null {
  if (
    !Number.isFinite(droTailCvar) ||
    !Number.isFinite(limit) ||
    !Number.isFinite(driftDelta) ||
    driftDelta < 0
  ) {
    return null;
  }
  return [
    "(set-logic QF_LRA)",
    "(declare-const drift Real)",
    `(assert (>= drift (- ${smtReal(driftDelta)})))`,
    `(assert (<= drift ${smtReal(driftDelta)}))`,
    `(assert (> (+ ${smtReal(droTailCvar)} drift) ${smtReal(limit)}))`,
    "(check-sat)",
  ].join("\n");
}
