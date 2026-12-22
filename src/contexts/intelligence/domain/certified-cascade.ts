/**
 * Track 48 (`CertifiedCascade` from `sethdford/ai-research`): Verifier-Gated Certified
 * Inference Cascade Router with exact finite-sample Clopper–Pearson Conformal Risk Control
 * (F1 pure domain, zero external dependencies).
 *
 * Implements the 9 Lean-verified cascade guarantees:
 *   - `cascade_breakeven_savings` & `cascade_kfold_cost_reduction`
 *   - `sound_verifier_bounds_cascade_error` & `sound_verifier_beats_leaky_judge`
 *   - `cascade_latency_speedup` & `conformal_ucb_monotone_gate`
 */
import {
  type CatalogModel,
  type ComplexityTier,
  FRONTIER_MODEL_CATALOG,
  type ModelProvider,
  type PipelineStage,
  selectModelForStage,
} from "./model-router";

export type CascadeVerifierKind = "z3" | "ast" | "test" | "sql";

export interface CascadeEconomicsInput {
  readonly smallCostPerReq: number;
  readonly verifierCostPerReq: number;
  readonly frontierCostPerReq: number;
  readonly smallLatencyMs: number;
  readonly verifierLatencyMs: number;
  readonly frontierLatencyMs: number;
  readonly escalationRate: number;
}

export interface CascadeEconomicsReport {
  readonly expectedCostPerReq: number;
  readonly costSavingsFactor: number;
  readonly strictlyCheaper: boolean;
  readonly expectedLatencyMs: number;
  readonly latencySpeedupFactor: number;
  readonly strictlyFaster: boolean;
  readonly breakevenEscalationRate: number;
}

export interface CascadeDecisionInput {
  readonly stage: PipelineStage;
  readonly tier: ComplexityTier;
  readonly fastModel: string;
  readonly frontierModel: string;
  readonly verifierPassed: boolean;
  readonly verifierKind: CascadeVerifierKind;
  readonly calFailures: number;
  readonly calSamples: number;
  readonly alpha?: number;
  readonly delta?: number;
}

export interface CascadeDecision {
  readonly action: "ACCEPT_FAST" | "ESCALATE_FRONTIER";
  readonly selectedModel: string;
  readonly fastModel: string;
  readonly frontierModel: string;
  readonly verifierKind: CascadeVerifierKind;
  readonly verifierPassed: boolean;
  readonly conformalUcb: number;
  readonly alpha: number;
  readonly delta: number;
  readonly certifiedRiskBounded: boolean;
  readonly reason: string;
}

export interface CertifiedCascadePlan {
  readonly stage: PipelineStage;
  readonly tier: ComplexityTier;
  readonly fastCandidate: CatalogModel;
  readonly frontierFallback: CatalogModel;
  readonly conformalUcb: number;
  readonly alpha: number;
  readonly delta: number;
  readonly certifiedRiskBounded: boolean;
  readonly economics: CascadeEconomicsReport;
}

function logGamma(z: number): number {
  const g = 7;
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
    1.5056327351493116e-7,
  ];
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  const x = z - 1;
  let a = c[0] ?? 1;
  for (let i = 1; i < g + 2; i++) a += (c[i] ?? 0) / (x + i);
  const t = x + g + 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

function binomialCdf(k: number, n: number, p: number): number {
  if (p <= 0) return 1;
  if (p >= 1) return k >= n ? 1 : 0;
  const logN = logGamma(n + 1);
  const lp = Math.log(p);
  const lq = Math.log(1 - p);
  let sum = 0;
  for (let i = 0; i <= k; i++) {
    const logTerm = logN - logGamma(i + 1) - logGamma(n - i + 1) + i * lp + (n - i) * lq;
    sum += Math.exp(logTerm);
  }
  return Math.min(1, sum);
}

/** Exact finite-sample `(1 - delta)` Clopper–Pearson UCB for `Binomial(n, p)` (zero deps). */
export function clopperPearsonUcb(failures: number, samples: number, delta = 0.01): number {
  if (samples <= 0 || failures >= samples) return 1;
  const k = Math.max(0, Math.floor(failures));
  const n = Math.floor(samples);
  const d = Math.min(0.5, Math.max(1e-12, delta));
  if (k === 0) return 1 - d ** (1 / n);
  let lo = k / n;
  let hi = 1;
  for (let iter = 0; iter < 64; iter++) {
    const mid = (lo + hi) / 2;
    if (binomialCdf(k, n, mid) > d) lo = mid;
    else hi = mid;
  }
  return Number(hi.toFixed(6));
}

/** Evaluates cascade cost & latency economics against Always-Frontier baseline. */
export function evaluateCascadeEconomics(input: CascadeEconomicsInput): CascadeEconomicsReport {
  const esc = Math.min(1, Math.max(0, input.escalationRate));
  const cBase = Math.max(1e-9, input.frontierCostPerReq);
  const tBase = Math.max(1e-9, input.frontierLatencyMs);
  const expectedCost = input.smallCostPerReq + input.verifierCostPerReq + esc * cBase;
  const expectedLat = input.smallLatencyMs + input.verifierLatencyMs + esc * tBase;
  const breakeven = Math.max(0, 1 - (input.smallCostPerReq + input.verifierCostPerReq) / cBase);
  return {
    expectedCostPerReq: Number(expectedCost.toFixed(8)),
    costSavingsFactor: Number((cBase / Math.max(1e-9, expectedCost)).toFixed(2)),
    strictlyCheaper: expectedCost < cBase,
    expectedLatencyMs: Number(expectedLat.toFixed(2)),
    latencySpeedupFactor: Number((tBase / Math.max(1e-9, expectedLat)).toFixed(2)),
    strictlyFaster: expectedLat < tBase,
    breakevenEscalationRate: Number(breakeven.toFixed(4)),
  };
}

/** Fail-closed cascade gate: accepts fast output ONLY if deterministic verifier passes & UCB <= alpha. */
export function decideCascadeStep(input: CascadeDecisionInput): CascadeDecision {
  const alpha = input.alpha ?? 0.05;
  const delta = input.delta ?? 0.01;
  const ucb = clopperPearsonUcb(input.calFailures, input.calSamples, delta);
  const certifiedRiskBounded = ucb <= alpha;
  if (input.verifierPassed && certifiedRiskBounded) {
    return {
      action: "ACCEPT_FAST",
      selectedModel: input.fastModel,
      fastModel: input.fastModel,
      frontierModel: input.frontierModel,
      verifierKind: input.verifierKind,
      verifierPassed: true,
      conformalUcb: ucb,
      alpha,
      delta,
      certifiedRiskBounded: true,
      reason: `Deterministic ${input.verifierKind} verifier passed with ${(100 * (1 - delta)).toFixed(0)}% Clopper-Pearson UCB ${(ucb * 100).toFixed(2)}% <= alpha ${(alpha * 100).toFixed(2)}%`,
    };
  }
  const reason = !input.verifierPassed
    ? `Deterministic ${input.verifierKind} verifier rejected fast output — escalating to ${input.frontierModel}`
    : `Calibration UCB ${(ucb * 100).toFixed(2)}% exceeds risk ceiling ${(alpha * 100).toFixed(2)}% — fail-closed escalation to ${input.frontierModel}`;
  return {
    action: "ESCALATE_FRONTIER",
    selectedModel: input.frontierModel,
    fastModel: input.fastModel,
    frontierModel: input.frontierModel,
    verifierKind: input.verifierKind,
    verifierPassed: input.verifierPassed,
    conformalUcb: ucb,
    alpha,
    delta,
    certifiedRiskBounded,
    reason,
  };
}

function pickCatalogModel(id: string, fallback: CatalogModel): CatalogModel {
  return FRONTIER_MODEL_CATALOG.find((m) => m.id === id) ?? fallback;
}

function selectCascadePair(
  stage: PipelineStage,
  providers: readonly ModelProvider[],
): { readonly fastCandidate: CatalogModel; readonly frontierFallback: CatalogModel } {
  const allowedList: readonly ModelProvider[] =
    providers.length > 0 ? providers : ["anthropic", "openai", "google"];
  const allowed = new Set<ModelProvider>(allowedList);
  const pool = FRONTIER_MODEL_CATALOG.filter((m) => allowed.has(m.provider));
  const fastCandidate =
    [...pool].sort((a, b) => a.outputUsdPerM - b.outputUsdPerM)[0] ??
    (FRONTIER_MODEL_CATALOG[0] as CatalogModel);
  const frontierPick = selectModelForStage(stage, "XL", allowedList);
  const frontierFallback = pickCatalogModel(
    frontierPick.model,
    [...pool].sort((a, b) => b.outputUsdPerM - a.outputUsdPerM)[0] ?? fastCandidate,
  );
  return { fastCandidate, frontierFallback };
}

/**
 * Plans a small->frontier cascade from catalog pricing. Its risk is certified only by measured answers
 * (`calSamples`, `calFailures`); without them the bound is 100%.
 */
export function planCertifiedCascade(
  stage: PipelineStage,
  tier: ComplexityTier,
  providers: readonly ModelProvider[],
  opts: {
    readonly calFailures?: number;
    readonly calSamples?: number;
    readonly alpha?: number;
    readonly delta?: number;
    readonly escalationRate?: number;
  } = {},
): CertifiedCascadePlan {
  const { fastCandidate, frontierFallback } = selectCascadePair(stage, providers);
  const alpha = opts.alpha ?? 0.05;
  const delta = opts.delta ?? 0.01;
  const ucb = clopperPearsonUcb(opts.calFailures ?? 0, opts.calSamples ?? 0, delta);
  const economics = evaluateCascadeEconomics({
    smallCostPerReq: (fastCandidate.inputUsdPerM + fastCandidate.outputUsdPerM) / 2_000,
    verifierCostPerReq: 0.00001,
    frontierCostPerReq: (frontierFallback.inputUsdPerM + frontierFallback.outputUsdPerM) / 2_000,
    smallLatencyMs: fastCandidate.tier === "fast" ? 180 : 450,
    verifierLatencyMs: 2.0,
    frontierLatencyMs: 2400,
    escalationRate: opts.escalationRate ?? 0.2233,
  });
  return {
    stage,
    tier,
    fastCandidate,
    frontierFallback,
    conformalUcb: ucb,
    alpha,
    delta,
    certifiedRiskBounded: ucb <= alpha,
    economics,
  };
}
