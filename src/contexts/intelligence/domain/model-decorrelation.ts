/**
 * Pure F1 Reviewer & Judge Model-Family Decorrelation Policy (#8994).
 *
 * Ensures review, judge, and tournament-judge stages never share the builder's
 * model family (eliminating correlated review blind spots), failing closed with
 * a clear remediation error instead of silently falling back to the same family.
 */
import { err, ok, type Result } from "../../../shared/kernel/result";

export type ModelFamily = "anthropic" | "openai" | "google" | "local" | "unknown";

export const DECORRELATED_EVALUATOR_STAGES = new Set([
  "review",
  "judge",
  "tournament_judge",
  "adversarial_review",
]);

export interface ModelDecorrelationPlan {
  readonly builderModel: string;
  readonly stageModels: Readonly<Record<string, string>>;
  /** Explicit escape hatch (`SHIPWRIGHT_ALLOW_CORRELATED_REVIEW=1`), logged in every decision. */
  readonly allowCorrelatedOverride?: boolean;
}

export interface DecorrelationDecision {
  readonly builderFamily: ModelFamily;
  readonly reviewerFamilies: Readonly<Record<string, ModelFamily>>;
  readonly decorrelated: boolean;
  readonly overridden: boolean;
}

export interface DecorrelationError {
  readonly kind: "correlated_review_family" | "missing_decorrelated_family";
  readonly stage: string;
  readonly builderFamily: ModelFamily;
  readonly message: string;
}

export function inferModelFamily(model: string): ModelFamily {
  const s = model.trim().toLowerCase();
  if (!s) return "unknown";
  if (/(claude|sonnet|opus|haiku|anthropic)/.test(s)) return "anthropic";
  if (/(gpt|o1|o3|o4|openai|codex)/.test(s)) return "openai";
  if (/(gemini|google)/.test(s)) return "google";
  if (/(llama|qwen|mistral|deepseek|ollama|local|vllm)/.test(s)) return "local";
  return "unknown";
}

/** Rejects any routing plan where a review/judge stage shares the builder's model family. */
export function enforceReviewerDecorrelation(
  plan: ModelDecorrelationPlan,
): Result<DecorrelationDecision, DecorrelationError> {
  const builderFamily = inferModelFamily(plan.builderModel);
  const reviewerFamilies: Record<string, ModelFamily> = {};
  let correlatedStage: string | null = null;
  for (const [stage, model] of Object.entries(plan.stageModels)) {
    if (!DECORRELATED_EVALUATOR_STAGES.has(stage)) continue;
    const fam = inferModelFamily(model);
    reviewerFamilies[stage] = fam;
    if (fam === "unknown" || fam === builderFamily) correlatedStage = stage;
  }
  if (correlatedStage && !plan.allowCorrelatedOverride) {
    return err({
      kind: "correlated_review_family",
      stage: correlatedStage,
      builderFamily,
      message: `Stage "${correlatedStage}" shares builder model family "${builderFamily}". Configure a distinct provider family (e.g., gemini or openai) or set SHIPWRIGHT_ALLOW_CORRELATED_REVIEW=1 explicitly.`,
    });
  }
  return ok({
    builderFamily,
    reviewerFamilies,
    decorrelated: correlatedStage === null,
    overridden: correlatedStage !== null && Boolean(plan.allowCorrelatedOverride),
  });
}

/** Selects a configured reviewer model from a different family than the builder, or fails closed. */
export function pickDecorrelatedReviewerModel(
  builderModel: string,
  configuredCandidates: readonly string[],
): Result<
  {
    readonly model: string;
    readonly builderFamily: ModelFamily;
    readonly reviewerFamily: ModelFamily;
  },
  DecorrelationError
> {
  const builderFamily = inferModelFamily(builderModel);
  for (const candidate of configuredCandidates) {
    const reviewerFamily = inferModelFamily(candidate);
    if (reviewerFamily !== "unknown" && reviewerFamily !== builderFamily) {
      return ok({ model: candidate, builderFamily, reviewerFamily });
    }
  }
  return err({
    kind: "missing_decorrelated_family",
    stage: "review",
    builderFamily,
    message: `No decorrelated reviewer model configured for builder family "${builderFamily}". Configure an alternative provider (OPENAI_API_KEY, GEMINI_API_KEY, or SHIPWRIGHT_LOCAL_LLM_URL) — silent same-family fallback is disabled.`,
  });
}
