/**
 * Judge/reviewer model decorrelation and position-swapping helpers (#8819).
 * Prevents a model from grading its own outputs by selecting a distinct default
 * evaluator model alias (per `config/models.json`) and supporting order-swapped
 * pairwise judgements. Pure domain (F1).
 */

const DECORRELATED_ALIAS: Readonly<Record<string, string>> = {
  opus: "sonnet",
  sonnet: "opus",
  haiku: "sonnet",
};

function familyOf(model: string): string {
  const lower = model.trim().toLowerCase();
  if (lower.includes("opus")) return "opus";
  if (lower.includes("sonnet")) return "sonnet";
  if (lower.includes("haiku")) return "haiku";
  return lower;
}

/**
 * Picks a default judge/reviewer model alias (`config/models.json`) from a different
 * model family than `builderModel` (#8819).
 */
export function decorrelatedJudgeModel(builderModel: string): string {
  const family = familyOf(builderModel);
  return DECORRELATED_ALIAS[family] ?? "sonnet";
}

/** True when judge and builder belong to distinct model families. */
export function isDecorrelated(builderModel: string, judgeModel: string): boolean {
  return familyOf(builderModel) !== familyOf(judgeModel);
}

export interface SwappedPair<T> {
  readonly forward: readonly [T, T];
  readonly reverse: readonly [T, T];
}

/** Produces both presentation orders for position-bias-free pairwise evaluation (#8819). */
export function swappedPositions<T>(a: T, b: T): SwappedPair<T> {
  return {
    forward: [a, b],
    reverse: [b, a],
  };
}
