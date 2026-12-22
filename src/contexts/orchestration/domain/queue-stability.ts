/**
 * Pure F1 PatchGuard Vulnerability & Issue Queue Stability Analyzer.
 *
 * Ports queue-stability conditions from `sethdford/ai-research`
 * (`patch-guard-lean/lean/PatchGuard.lean`):
 *   A verified remediation pipeline with arrival rate `lambda` and verified
 *   fix throughput `mu` is backlog-stable iff `mu > lambda` (utilization `rho = lambda / mu < 1`),
 *   yielding steady-state M/M/1 queue depth `L = rho / (1 - rho)`.
 *   When `mu <= lambda`, backlog grows unboundedly at `(lambda - mu)` per window
 *   unless concurrency scales by at least `ceil(lambda / (0.8 * mu))`.
 */

export interface QueueStabilityInput {
  /** Incoming issues/CVEs per window (lambda >= 0). */
  readonly arrivalRatePerWindow: number;
  /** Verified merged fixes per window (mu >= 0). */
  readonly verifiedThroughputPerWindow: number;
  /** Window duration in hours (default 24). */
  readonly windowHours?: number;
  /** Current open backlog size (default 0). */
  readonly currentBacklog?: number;
}

export type QueueStabilityRegime = "stable" | "saturated" | "diverging";

export interface QueueStabilityReport {
  readonly arrivalRatePerWindow: number;
  readonly verifiedThroughputPerWindow: number;
  readonly windowHours: number;
  readonly utilization: number;
  readonly stable: boolean;
  readonly regime: QueueStabilityRegime;
  readonly expectedSteadyStateBacklog: number | null;
  readonly projectedBacklogDeltaPerWindow: number;
  readonly projectedBacklogAfter5Windows: number;
  readonly recommendedConcurrencyMultiplier: number;
  readonly reason: string;
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

function classifyRegime(stable: boolean, rho: number): QueueStabilityRegime {
  if (!stable || rho >= 1) return "diverging";
  if (rho >= 0.85) return "saturated";
  return "stable";
}

function computeMultiplier(lambda: number, mu: number, stable: boolean, rho: number): number {
  if (lambda === 0 || (stable && rho <= 0.8)) return 1;
  if (mu <= 0) return Math.max(2, Math.ceil(lambda));
  return Math.max(2, Math.ceil(lambda / (0.8 * mu)));
}

function reasonFor(
  regime: QueueStabilityRegime,
  lambda: number,
  mu: number,
  multiplier: number,
  utilization: number,
  expectedSteadyStateBacklog: number | null,
) {
  if (regime === "diverging")
    return `Backlog diverging: arrival lambda=${lambda} >= verified throughput mu=${mu}; scale concurrency ${multiplier}x`;
  if (regime === "saturated")
    return `Queue near saturation (rho=${utilization}); recommend ${multiplier}x worker headroom`;
  return `Queue stable (mu=${mu} > lambda=${lambda}, rho=${utilization}, E[L]=${expectedSteadyStateBacklog ?? 0})`;
}

function utilizationFor(lambda: number, mu: number) {
  if (lambda === 0) return 0;
  if (mu === 0) return Number.POSITIVE_INFINITY;
  return round4(lambda / mu);
}

/** Assesses whether verified remediation throughput outpaces incoming arrivals (mu > lambda). */
export function assessQueueStability(input: QueueStabilityInput): QueueStabilityReport {
  const lambda = Math.max(
    0,
    Number.isFinite(input.arrivalRatePerWindow) ? input.arrivalRatePerWindow : 0,
  );
  const mu = Math.max(
    0,
    Number.isFinite(input.verifiedThroughputPerWindow) ? input.verifiedThroughputPerWindow : 0,
  );
  const windowHours = Math.max(1, input.windowHours ?? 24);
  const backlog = Math.max(0, input.currentBacklog ?? 0);
  const stable = lambda === 0 || mu > lambda;
  const utilization = utilizationFor(lambda, mu);
  const regime = classifyRegime(stable, utilization);
  const expectedSteadyStateBacklog =
    stable && utilization < 1 ? round4(utilization / (1 - utilization)) : null;
  const delta = round4(lambda - mu);
  const projectedBacklogAfter5Windows = round4(Math.max(0, backlog + 5 * delta));
  const multiplier = computeMultiplier(lambda, mu, stable, utilization);
  const reason = reasonFor(regime, lambda, mu, multiplier, utilization, expectedSteadyStateBacklog);
  return {
    arrivalRatePerWindow: lambda,
    verifiedThroughputPerWindow: mu,
    windowHours,
    utilization,
    stable,
    regime,
    expectedSteadyStateBacklog,
    projectedBacklogDeltaPerWindow: delta,
    projectedBacklogAfter5Windows,
    recommendedConcurrencyMultiplier: multiplier,
    reason,
  };
}
