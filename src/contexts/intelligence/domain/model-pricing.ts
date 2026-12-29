/** What each Claude tier costs, in USD per million tokens: list prices as of 2026-12-26. */
export type ModelTier = "opus" | "sonnet" | "haiku";

export interface ModelRate {
  readonly inputPerM: number;
  readonly outputPerM: number;
}

export type ModelPricingTable = Readonly<Record<ModelTier, ModelRate>>;

export const DEFAULT_MODEL_PRICING: ModelPricingTable = {
  opus: { inputPerM: 4.0, outputPerM: 20.0 },
  sonnet: { inputPerM: 2.0, outputPerM: 10.0 },
  haiku: { inputPerM: 0.1, outputPerM: 0.5 },
};

/** The tier a model name says it is, or undefined when it names none. */
export function knownModelTier(model: string): ModelTier | undefined {
  const m = model.trim().toLowerCase();
  if (/(?:^|-)opus(?:-|$)/.test(m)) return "opus";
  if (/(?:^|-)haiku(?:-|$)/.test(m)) return "haiku";
  if (/(?:^|-)sonnet(?:-|$)/.test(m)) return "sonnet";
  return undefined;
}

/** The tier whose price a model gets: an unknown one is priced as Sonnet. */
export const resolveModelTier = (model: string): ModelTier => knownModelTier(model) ?? "sonnet";

/** What a cached token costs, next to one that was not cached. */
export const CACHE_WRITE_SHARE = 1.25;
export const CACHE_READ_SHARE: Readonly<Record<ModelTier, number>> = {
  opus: 0.05,
  sonnet: 0.05,
  haiku: 0.1,
};

/** Haiku costs five times as much for a prompt of more than 100,000 tokens, cached ones included. */
export const longPromptFactor = (tier: ModelTier, promptTokens: number): number =>
  tier === "haiku" && promptTokens > 100_000 ? 5 : 1;
