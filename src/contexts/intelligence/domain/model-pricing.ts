/** What each Claude tier costs, in USD per million tokens. */
export type ModelTier = "opus" | "sonnet" | "haiku";

export interface ModelRate {
  readonly inputPerM: number;
  readonly outputPerM: number;
}

export type ModelPricingTable = Readonly<Record<ModelTier, ModelRate>>;

export const DEFAULT_MODEL_PRICING: ModelPricingTable = {
  opus: { inputPerM: 5.0, outputPerM: 25.0 },
  sonnet: { inputPerM: 3.0, outputPerM: 15.0 },
  haiku: { inputPerM: 1.0, outputPerM: 5.0 },
};
