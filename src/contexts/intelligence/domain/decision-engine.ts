/**
 * Pure domain logic for `shipwright decide`, `shipwright predict`, and `shipwright intelligence` (F1 — zero I/O).
 */

export type DecisionTier = "auto" | "propose" | "draft";

export interface SignalCandidate {
  readonly id: string;
  readonly signal: string;
  readonly category: string;
  readonly title: string;
  readonly description?: string;
  readonly risk_score?: number;
  readonly confidence?: number | string;
  readonly dedup_key?: string;
}

export interface ScoredDecision {
  readonly candidate: SignalCandidate;
  readonly tier: DecisionTier;
  readonly valueScore: number;
}

export interface PredictiveRiskResult {
  readonly risk_score: number;
  readonly level: "low" | "medium" | "high" | "critical";
  readonly factors: readonly string[];
}

export interface AnomalyCheckResult {
  readonly status: "normal" | "warning" | "critical";
  readonly ratio: number;
  readonly value: number;
  readonly baseline: number;
}

export function classifyDecisionTier(candidate: SignalCandidate): DecisionTier {
  const risk = Number(candidate.risk_score ?? 50);
  const conf = Number(candidate.confidence ?? 0.5);
  if (candidate.category === "new_feature" || risk >= 70) return "draft";
  if (
    (candidate.category === "deps_patch" ||
      candidate.category === "security_patch" ||
      candidate.category === "doc_sync") &&
    risk <= 35 &&
    conf >= 0.85
  ) {
    return "auto";
  }
  return "propose";
}

export function scoreCandidate(candidate: SignalCandidate): ScoredDecision {
  const risk = Math.min(100, Math.max(0, Number(candidate.risk_score ?? 50)));
  const conf = Math.min(1, Math.max(0, Number(candidate.confidence ?? 0.5)));
  const valueScore = Math.round((100 - risk * 0.5) * conf);
  return { candidate, tier: classifyDecisionTier(candidate), valueScore };
}

function levelFor(bounded: number) {
  if (bounded >= 75) return "critical";
  if (bounded >= 50) return "high";
  if (bounded >= 30) return "medium";
  return "low";
}

export function assessPredictiveRisk(text: string): PredictiveRiskResult {
  const lower = text.toLowerCase();
  const factors: string[] = [];
  let score = 20;
  const rules: Array<[RegExp, number, string]> = [
    [/migration|schema|database/, 25, "database-schema"],
    [/auth|security|crypto|token/, 25, "security-sensitive"],
    [/refactor|rewrite|architecture|distributed/, 20, "high-complexity"],
    [/concurrency|race|lock|deadlock/, 20, "concurrency-risk"],
    [/deploy|production|rollback/, 15, "production-blast-radius"],
  ];
  for (const [re, delta, label] of rules) {
    if (re.test(lower)) {
      score += delta;
      factors.push(label);
    }
  }
  const bounded = Math.min(100, Math.max(0, score));
  const level = levelFor(bounded);
  return { risk_score: bounded, level, factors };
}

function statusFor(value: number, baseline: number) {
  if (value > baseline * 3) return "critical";
  if (value > baseline * 2) return "warning";
  return "normal";
}

export function detectDurationAnomaly(value: number, baseline: number | null): AnomalyCheckResult {
  if (!baseline || baseline <= 0) {
    return { status: "normal", ratio: 1, value, baseline: baseline ?? 0 };
  }
  const ratio = Number((value / baseline).toFixed(2));
  const status = statusFor(value, baseline);
  return { status, ratio, value, baseline };
}

export function updateEmaBaseline(previous: number | null, current: number, alpha = 0.1): number {
  if (previous === null || !Number.isFinite(previous)) return current;
  return Math.round((previous * (1 - alpha) + current * alpha) * 100) / 100;
}

function recommendedModelFor(complexity: number) {
  if (complexity >= 7) return "opus";
  if (complexity <= 3) return "haiku";
  return "sonnet";
}

function templateFor(complexity: number) {
  if (complexity >= 7) return "full";
  if (complexity <= 3) return "fast";
  return "standard";
}

export function analyzeIssueIntelligence(title: string, body = "") {
  const risk = assessPredictiveRisk(`${title} ${body}`);
  const complexity = Math.max(1, Math.min(10, Math.round(risk.risk_score / 10)));
  const template = templateFor(complexity);
  return {
    complexity,
    risk_level: risk.level,
    recommended_template: template,
    key_risks: risk.factors,
    estimated_cost_usd: Number((complexity * 0.45).toFixed(2)),
    recommended_model: recommendedModelFor(complexity),
  };
}
