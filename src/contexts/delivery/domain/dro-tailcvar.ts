/**
 * Shipwright v13.0 Pillar 6 (ADR-0038): Exact Wasserstein-1 Distributionally Robust TailCVaR
 * (Mohajerin Esfahani & Kuhn 2018, Remark 6.6; Rockafellar–Uryasev Quantile Attainment) &
 * Z3 QF_LRA Continuous Drift Certification (F1 pure domain).
 *
 * Ported from `sethdford/ai-research` v39.1.0 `dro-portfolio-lean` (`DROWasserstein.lean`, `RU.lean`):
 *   sup_{Q : W_1(P_hat_N, Q) <= epsilon} CVaR_alpha^Q(L) = CVaR_alpha^{P_hat_N}(L) + epsilon / alpha
 *   where CVaR_alpha^{P_hat_N}(L) = tau* + (1 / (alpha * N)) * sum_i max(L_i - tau*, 0)
 *   attained at the (1 - alpha)-quantile tau* = sorted[ceil((1 - alpha) * N) - 1].
 *
 * Wired into BATS budget caps (`evaluateDroBatsBudget`) and progressive canary SLO gates
 * (`evaluateDroCanarySlo`) so tail-shift shocks never cause runaway spend or silent SLO breaches.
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

function round6(v: number): number {
  return Math.round(v * 1_000_000) / 1_000_000;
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

/**
 * Evaluates the Rockafellar–Uryasev objective `tau + (1 / (alpha * N)) * sum max(L_i - tau, 0)`
 * at a given threshold `tau` (used both at `tau*` and to verify optimality against arbitrary `tau`).
 */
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

/**
 * Computes exact empirical Rockafellar–Uryasev CVaR_alpha and Wasserstein-1 DRO TailCVaR
 * `CVaR_alpha(P_hat_N) + epsilon / alpha` (Remark 6.6). Fails closed on empty/non-finite inputs.
 */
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
  return {
    valid: true,
    sampleCount: sorted.length,
    alpha,
    epsilon,
    quantileTau: round6(quantileTau),
    empiricalCvar: round6(empiricalCvar),
    wassersteinPenalty: round6(wassersteinPenalty),
    droTailCvar: round6(empiricalCvar + wassersteinPenalty),
  };
}

/** Evaluates a BATS iteration budget cap under Wasserstein-1 worst-case tail cost shift. */
export function evaluateDroBatsBudget(input: {
  readonly historicalCostsUsd: readonly number[];
  readonly remainingBudgetUsd: number;
  readonly alpha: number;
  readonly epsilon: number;
}): DroBatsBudgetVerdict {
  const cvar = computeWassersteinDroCvar(input.historicalCostsUsd, input.alpha, input.epsilon);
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
  const headroomUsd = round6(input.remainingBudgetUsd - cvar.droTailCvar);
  const decision =
    cvar.droTailCvar > input.remainingBudgetUsd
      ? "DENY_TAIL_RISK"
      : cvar.droTailCvar > input.remainingBudgetUsd * 0.8
        ? "THROTTLE"
        : "ALLOW";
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
  const cvar = computeWassersteinDroCvar(input.sampleLatenciesMs, input.alpha, input.epsilon);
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
  const marginMs = round6(input.sloLimitMs - cvar.droTailCvar);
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
  if (!Number.isFinite(v)) return "0.0";
  return v < 0 ? `(- ${Math.abs(v).toFixed(6)})` : v.toFixed(6);
}

/**
 * Compiles a Z3 `QF_LRA` continuous drift certificate proving that for every real perturbation
 * `|drift| <= driftDelta`, `droTailCvar + drift <= limit` (`unsat` = PROVED_DRIFT_SAFE).
 */
export function compileDroDriftSmt2(
  droTailCvar: number,
  limit: number,
  driftDelta: number,
): string {
  const d = Math.max(0, Number.isFinite(driftDelta) ? driftDelta : 0);
  return [
    "(set-logic QF_LRA)",
    "(declare-const drift Real)",
    `(assert (>= drift (- ${smtReal(d)})))`,
    `(assert (<= drift ${smtReal(d)}))`,
    `(assert (> (+ ${smtReal(droTailCvar)} drift) ${smtReal(limit)}))`,
    "(check-sat)",
  ].join("\n");
}
