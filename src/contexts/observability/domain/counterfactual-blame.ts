/**
 * Counterfactual Multi-Agent Credit Assignment (arXiv:2612.22657) &
 * Maintainer Mental Modeling / Theory-of-Mind SWE (SWE-Journey / ToM-SWE).
 *
 * Pure F1 domain module — zero I/O, deterministic causal attribution and taste alignment.
 */

export type SpanOutcome = "ok" | "warn" | "error";

export interface CausalSpan {
  readonly spanId: string;
  readonly parentSpanId?: string;
  readonly stage: string;
  readonly actor: string;
  readonly modelFamily: string;
  readonly tool: string;
  readonly targetPath: string;
  readonly outcome: SpanOutcome;
  readonly anomalyScore: number; // 0.0 (nominal) .. 1.0 (severe anomaly)
}

export interface CreditAttribution {
  readonly spanId: string;
  readonly stage: string;
  readonly actor: string;
  readonly modelFamily: string;
  readonly responsibilityScore: number; // normalized [0, 1], sums to 1.0
  readonly counterfactualDelta: number; // estimated incident reduction if span fixed
  readonly reason: string;
}

export type FeedbackTarget =
  "mgm_scaffold" | "cascade_router" | "canary_invariant" | "governance_rule";

export interface CounterfactualBlameReport {
  readonly schema: 1;
  readonly incidentId: string;
  readonly rootCauseSpanId: string;
  readonly attributions: readonly CreditAttribution[];
  readonly recommendedFeedbackTarget: FeedbackTarget;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function collectAncestorChain(
  spans: readonly CausalSpan[],
  failedSpanId: string,
): readonly CausalSpan[] {
  const byId = new Map<string, CausalSpan>();
  for (const s of spans) byId.set(s.spanId, s);
  const chain: CausalSpan[] = [];
  const seen = new Set<string>();
  let cursor = byId.get(failedSpanId);
  while (cursor && !seen.has(cursor.spanId)) {
    seen.add(cursor.spanId);
    chain.push(cursor);
    cursor = cursor.parentSpanId ? byId.get(cursor.parentSpanId) : undefined;
  }
  return chain.reverse();
}

function reasonFor(isFirstNonOk: boolean, span: CausalSpan, anomaly: number) {
  if (isFirstNonOk)
    return `First non-nominal causal origin (${span.outcome}, anomaly=${anomaly.toFixed(2)}) in stage ${span.stage}`;
  if (span.outcome === "error")
    return `Error propagation in stage ${span.stage} via ${span.tool} (anomaly=${anomaly.toFixed(2)})`;
  return `Upstream contributor in stage ${span.stage} (${span.outcome}, anomaly=${anomaly.toFixed(2)})`;
}

function outcomeWeightFor(span: CausalSpan) {
  if (span.outcome === "error") return 1.0;
  if (span.outcome === "warn") return 0.55;
  return 0.15;
}

function scoreSpanRaw(
  span: CausalSpan,
  depthFromRoot: number,
  chainLength: number,
  isFirstNonOk: boolean,
): { raw: number; delta: number; reason: string } {
  const anomaly = clamp01(span.anomalyScore);
  const outcomeWeight = outcomeWeightFor(span);
  const originBonus = isFirstNonOk ? 0.85 : 0;
  const upstreamMultiplier =
    1 + 0.35 * ((chainLength - 1 - depthFromRoot) / Math.max(1, chainLength));
  const raw = Math.max(0.01, (outcomeWeight + anomaly * 1.1 + originBonus) * upstreamMultiplier);
  const delta = clamp01(outcomeWeight * 0.45 + anomaly * 0.45 + (isFirstNonOk ? 0.25 : 0));
  const reason = reasonFor(isFirstNonOk, span, anomaly);
  return { raw, delta: round4(delta), reason };
}

function pickFeedbackTarget(root: CausalSpan): FeedbackTarget {
  const stage = root.stage.toLowerCase();
  const tool = root.tool.toLowerCase();
  if (stage.includes("guard") || stage.includes("policy") || tool.includes("policy")) {
    return "governance_rule";
  }
  if (stage.includes("canary") || stage.includes("deploy") || stage.includes("runtime")) {
    return "canary_invariant";
  }
  if (stage.includes("route") || stage.includes("model") || root.anomalyScore >= 0.85) {
    return "cascade_router";
  }
  return "mgm_scaffold";
}

function buildAttributions(chain: readonly CausalSpan[]): CreditAttribution[] {
  const firstNonOkIdx = chain.findIndex((s) => s.outcome !== "ok" || s.anomalyScore >= 0.5);
  const scored = chain.map((span, idx) => ({
    span,
    ...scoreSpanRaw(span, idx, chain.length, idx === firstNonOkIdx),
  }));
  const totalRaw = scored.reduce((acc, s) => acc + s.raw, 0);
  return scored
    .map((e) => ({
      spanId: e.span.spanId,
      stage: e.span.stage,
      actor: e.span.actor,
      modelFamily: e.span.modelFamily,
      responsibilityScore: round4(e.raw / totalRaw),
      counterfactualDelta: e.delta,
      reason: e.reason,
    }))
    .sort((a, b) => b.responsibilityScore - a.responsibilityScore);
}

/**
 * Walks the ancestor causal chain ending at `failedSpanId` and assigns normalized
 * counterfactual credit summing to 1.0 so downstream optimization updates the true root cause.
 */
export function assignCounterfactualCredit(
  incidentId: string,
  spans: readonly CausalSpan[],
  failedSpanId: string,
): CounterfactualBlameReport {
  const chain = collectAncestorChain(spans, failedSpanId);
  const first = chain[0];
  if (!first) {
    return {
      schema: 1,
      incidentId,
      rootCauseSpanId: failedSpanId,
      attributions: [],
      recommendedFeedbackTarget: "canary_invariant",
    };
  }
  const attributions = buildAttributions(chain);
  const rootSpan = chain.find((s) => s.spanId === attributions[0]?.spanId) ?? first;
  return {
    schema: 1,
    incidentId,
    rootCauseSpanId: rootSpan.spanId,
    attributions,
    recommendedFeedbackTarget: pickFeedbackTarget(rootSpan),
  };
}
