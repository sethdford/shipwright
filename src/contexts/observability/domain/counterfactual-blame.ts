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

function scoreSpanRaw(
  span: CausalSpan,
  depthFromRoot: number,
  chainLength: number,
  isFirstNonOk: boolean,
): { raw: number; delta: number; reason: string } {
  const anomaly = clamp01(span.anomalyScore);
  const outcomeWeight = span.outcome === "error" ? 1.0 : span.outcome === "warn" ? 0.55 : 0.15;
  const originBonus = isFirstNonOk ? 0.85 : 0;
  const upstreamMultiplier =
    1 + 0.35 * ((chainLength - 1 - depthFromRoot) / Math.max(1, chainLength));
  const raw = Math.max(0.01, (outcomeWeight + anomaly * 1.1 + originBonus) * upstreamMultiplier);
  const delta = clamp01(outcomeWeight * 0.45 + anomaly * 0.45 + (isFirstNonOk ? 0.25 : 0));
  const reason = isFirstNonOk
    ? `First non-nominal causal origin (${span.outcome}, anomaly=${anomaly.toFixed(2)}) in stage ${span.stage}`
    : span.outcome === "error"
      ? `Error propagation in stage ${span.stage} via ${span.tool} (anomaly=${anomaly.toFixed(2)})`
      : `Upstream contributor in stage ${span.stage} (${span.outcome}, anomaly=${anomaly.toFixed(2)})`;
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

export type NamingStyle = "camel" | "snake" | "kebab";

export interface MaintainerReviewSignal {
  readonly prId: string;
  readonly acceptedNamingStyle: NamingStyle;
  readonly maxPreferredDiffLines: number;
  readonly requiresAdrOnArchChange: boolean;
  readonly rejectedPatterns: readonly string[];
}

export interface MaintainerProfile {
  readonly schema: 1;
  readonly repo: string;
  readonly sampleSize: number;
  readonly preferredNamingStyle: NamingStyle;
  readonly maxPreferredDiffLines: number;
  readonly requiresAdrOnArchChange: boolean;
  readonly rejectedPatterns: readonly string[];
}

export interface CandidatePrTasteInput {
  readonly diffLines: number;
  readonly namingStyle: NamingStyle;
  readonly touchesArchitecture: boolean;
  readonly includesAdr: boolean;
  readonly detectedPatterns: readonly string[];
}

export type TasteViolationCode =
  "diff_too_large" | "naming_style_mismatch" | "missing_adr" | "rejected_pattern_present";

export interface TasteAlignmentResult {
  readonly score: number; // 0..100
  readonly aligned: boolean;
  readonly violations: readonly TasteViolationCode[];
  readonly notes: readonly string[];
}

function majorityNamingStyle(signals: readonly MaintainerReviewSignal[]): NamingStyle {
  const counts: Record<NamingStyle, number> = { camel: 0, snake: 0, kebab: 0 };
  for (const s of signals) counts[s.acceptedNamingStyle] += 1;
  if (counts.snake > counts.camel && counts.snake >= counts.kebab) return "snake";
  if (counts.kebab > counts.camel && counts.kebab > counts.snake) return "kebab";
  return "camel";
}

/** Synthesizes a silent maintainer mental model from historical merged/rejected PR signals. */
export function buildMaintainerProfile(
  repo: string,
  signals: readonly MaintainerReviewSignal[],
): MaintainerProfile {
  if (signals.length === 0) {
    return {
      schema: 1,
      repo,
      sampleSize: 0,
      preferredNamingStyle: "camel",
      maxPreferredDiffLines: 300,
      requiresAdrOnArchChange: true,
      rejectedPatterns: [],
    };
  }
  const sortedDiffs = signals.map((s) => s.maxPreferredDiffLines).sort((a, b) => a - b);
  const medianDiff = sortedDiffs[Math.floor(sortedDiffs.length / 2)] ?? 300;
  const adrVotes = signals.filter((s) => s.requiresAdrOnArchChange).length;
  const patternCounts = new Map<string, number>();
  for (const s of signals) {
    for (const p of s.rejectedPatterns) {
      patternCounts.set(p, (patternCounts.get(p) ?? 0) + 1);
    }
  }
  const rejectedPatterns = Array.from(patternCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([pattern]) => pattern);

  return {
    schema: 1,
    repo,
    sampleSize: signals.length,
    preferredNamingStyle: majorityNamingStyle(signals),
    maxPreferredDiffLines: medianDiff,
    requiresAdrOnArchChange: adrVotes * 2 >= signals.length,
    rejectedPatterns,
  };
}

interface TasteCheck {
  readonly ok: boolean;
  readonly code: TasteViolationCode;
  readonly penalty: number;
  readonly note: string;
}

function evaluateTasteChecks(
  profile: MaintainerProfile,
  candidate: CandidatePrTasteInput,
): readonly TasteCheck[] {
  const rejectedSet = new Set(profile.rejectedPatterns);
  const matched = candidate.detectedPatterns.filter((p) => rejectedSet.has(p));
  return [
    {
      ok: candidate.diffLines <= profile.maxPreferredDiffLines,
      code: "diff_too_large",
      penalty: 25,
      note: `Diff ${candidate.diffLines} LOC exceeds preferred ${profile.maxPreferredDiffLines} LOC`,
    },
    {
      ok: candidate.namingStyle === profile.preferredNamingStyle,
      code: "naming_style_mismatch",
      penalty: 15,
      note: `Naming '${candidate.namingStyle}' differs from '${profile.preferredNamingStyle}'`,
    },
    {
      ok: !(
        profile.requiresAdrOnArchChange &&
        candidate.touchesArchitecture &&
        !candidate.includesAdr
      ),
      code: "missing_adr",
      penalty: 30,
      note: "Architectural change is missing an ADR record",
    },
    {
      ok: matched.length === 0,
      code: "rejected_pattern_present",
      penalty: Math.min(40, matched.length * 20),
      note: `Contains maintainer-rejected pattern(s): ${matched.join(", ")}`,
    },
  ];
}

/** Scores a candidate PR (0..100) against the inferred maintainer mental model without nagging humans. */
export function scorePrTasteAlignment(
  profile: MaintainerProfile,
  candidate: CandidatePrTasteInput,
): TasteAlignmentResult {
  const failed = evaluateTasteChecks(profile, candidate).filter((c) => !c.ok);
  const score = Math.max(0, 100 - failed.reduce((acc, c) => acc + c.penalty, 0));
  return {
    score,
    aligned: failed.length === 0 && score >= 80,
    violations: failed.map((c) => c.code),
    notes: failed.map((c) => c.note),
  };
}
