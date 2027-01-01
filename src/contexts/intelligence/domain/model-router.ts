import type { PastRun } from "../../../shared/kernel/past-runs";
import { DEFAULT_MODEL_PRICING } from "./model-pricing";
import {
  betterThan,
  describeRecord,
  isProven,
  type ModelRecord,
  modelRecords,
} from "./model-record";

export type ModelProvider = "anthropic" | "openai" | "google" | "local";
export type PipelineStage = "triage" | "plan" | "build" | "test" | "review" | "redteam";
export type ComplexityTier = "S" | "M" | "L" | "XL";

export interface CatalogModel {
  readonly id: string;
  readonly provider: ModelProvider;
  readonly tier: "fast" | "balanced" | "frontier";
  readonly inputUsdPerM: number;
  readonly outputUsdPerM: number;
  readonly contextTokens: number;
  readonly strengths: readonly PipelineStage[];
}

export interface StageRouteDecision {
  readonly stage: PipelineStage;
  readonly provider: ModelProvider;
  readonly model: string;
  /** `record`: earlier runs decided. `catalog`: the default for a stage of this size, unproven here. */
  readonly basis: "record" | "catalog";
  readonly reason: string;
  /** What earlier runs did with each model in this stage. */
  readonly records: readonly ModelRecord[];
  readonly estimatedCostPer1kOutUsd: number;
}

export interface CrossFamilyReviewPlan {
  readonly authorProvider: ModelProvider;
  readonly reviewerProvider: ModelProvider;
  readonly reviewerModel: string;
  readonly independentFamily: boolean;
  readonly rationale: string;
}

/** The models beside Claude and their list prices as of 2026-12-26. */
export const FRONTIER_MODEL_CATALOG: readonly CatalogModel[] = [
  {
    id: "haiku",
    provider: "anthropic",
    tier: "fast",
    inputUsdPerM: DEFAULT_MODEL_PRICING.haiku.inputPerM,
    outputUsdPerM: DEFAULT_MODEL_PRICING.haiku.outputPerM,
    contextTokens: 1_000_000,
    strengths: ["triage", "test"],
  },
  {
    id: "sonnet",
    provider: "anthropic",
    tier: "balanced",
    inputUsdPerM: DEFAULT_MODEL_PRICING.sonnet.inputPerM,
    outputUsdPerM: DEFAULT_MODEL_PRICING.sonnet.outputPerM,
    contextTokens: 1_000_000,
    strengths: ["plan", "build", "test", "review"],
  },
  {
    id: "opus",
    provider: "anthropic",
    tier: "frontier",
    inputUsdPerM: DEFAULT_MODEL_PRICING.opus.inputPerM,
    outputUsdPerM: DEFAULT_MODEL_PRICING.opus.outputPerM,
    contextTokens: 1_000_000,
    strengths: ["plan", "build", "review", "redteam"],
  },
  {
    id: "gpt-6-luna",
    provider: "openai",
    tier: "fast",
    inputUsdPerM: 0.1,
    outputUsdPerM: 0.5,
    contextTokens: 256_000,
    strengths: ["triage", "test"],
  },
  {
    id: "gpt-6.2-sol",
    provider: "openai",
    tier: "balanced",
    inputUsdPerM: 2.0,
    outputUsdPerM: 10.0,
    contextTokens: 256_000,
    strengths: ["plan", "build", "test", "review"],
  },
  {
    id: "gpt-6.3-astra",
    provider: "openai",
    tier: "frontier",
    inputUsdPerM: 8.0,
    outputUsdPerM: 40.0,
    contextTokens: 256_000,
    strengths: ["plan", "build", "review", "redteam"],
  },
  {
    id: "gemini-3.8-flash",
    provider: "google",
    tier: "fast",
    inputUsdPerM: 1.5,
    outputUsdPerM: 7.5,
    contextTokens: 1_000_000,
    strengths: ["triage", "test", "review"],
  },
  {
    id: "gemini-4-carbon",
    provider: "google",
    tier: "frontier",
    inputUsdPerM: 4.0,
    outputUsdPerM: 20.0,
    contextTokens: 1_000_000,
    strengths: ["plan", "build", "review", "redteam"],
  },
  {
    id: "local/qwen2.5-coder-32b",
    provider: "local",
    tier: "balanced",
    inputUsdPerM: 0.0,
    outputUsdPerM: 0.0,
    contextTokens: 128_000,
    strengths: ["triage", "test", "build"],
  },
];

/** The providers that a call can reach with these settings: Claude always, the others when set up. */
export function configuredProviders(
  env: Readonly<Record<string, string | undefined>>,
): ModelProvider[] {
  const flag = (env.SHIPWRIGHT_MULTI_MODEL ?? "").trim().toLowerCase();
  if (flag !== "1" && flag !== "true") return ["anthropic"];
  const others: readonly (readonly [ModelProvider, string | undefined])[] = [
    ["openai", env.OPENAI_API_KEY],
    ["google", env.GEMINI_API_KEY],
    ["local", env.SHIPWRIGHT_LOCAL_LLM_URL],
  ];
  return ["anthropic", ...others.filter(([, setting]) => setting?.trim()).map(([name]) => name)];
}

export function inferProviderFromModel(model: string): ModelProvider {
  const lower = model.toLowerCase();
  if (lower.startsWith("local/") || lower.startsWith("ollama/") || lower.startsWith("vllm/")) {
    return "local";
  }
  if (
    lower.startsWith("gpt-") ||
    lower.startsWith("o1") ||
    lower.startsWith("o3") ||
    lower.startsWith("o4")
  ) {
    return "openai";
  }
  if (lower.startsWith("gemini-")) return "google";
  return "anthropic";
}

function desiredTierFor(stage: PipelineStage, complexity: ComplexityTier): CatalogModel["tier"] {
  if (stage === "triage") return "fast";
  if (stage === "test") return complexity === "XL" ? "balanced" : "fast";
  if (stage === "redteam" || complexity === "XL") return "frontier";
  if (stage === "plan" || stage === "review") return complexity === "L" ? "frontier" : "balanced";
  return complexity === "S" ? "balanced" : "frontier";
}

/** The pipeline's name for a stage of the router. Triage happens before a run begins. */
const RUN_STAGE: Readonly<Record<PipelineStage, string>> = {
  triage: "",
  plan: "plan",
  build: "build",
  test: "test",
  review: "review",
  redteam: "compound_quality",
};

export const recordsForStage = (past: readonly PastRun[], stage: PipelineStage) =>
  modelRecords(past, RUN_STAGE[stage]);

/** The models that fit a stage of this size, the cheapest first. */
function defaultsFor(
  stage: PipelineStage,
  complexity: ComplexityTier,
  allowed: ReadonlySet<ModelProvider>,
): readonly CatalogModel[] {
  const candidates = FRONTIER_MODEL_CATALOG.filter((m) => allowed.has(m.provider));
  const fits = candidates.filter((m) => m.strengths.includes(stage));
  const pool = fits.length > 0 ? fits : candidates;
  const tier = desiredTierFor(stage, complexity);
  const inTier = pool.filter((m) => m.tier === tier);
  return (inTier.length > 0 ? inTier : pool).toSorted((a, b) => a.outputUsdPerM - b.outputUsdPerM);
}

const SONNET = FRONTIER_MODEL_CATALOG[1] as CatalogModel;

/**
 * Picks the model for a pipeline stage. The default is the cheapest one of the tier that the stage and
 * its size ask for. Another model takes its place only when earlier runs of this repository prove it
 * (`betterThan`); without such runs the answer says that it is only the default.
 */
export function selectModelForStage(
  stage: PipelineStage,
  complexity: ComplexityTier,
  availableProviders: readonly ModelProvider[],
  past: readonly PastRun[] = [],
): StageRouteDecision {
  const allowed = new Set<ModelProvider>(
    availableProviders.length > 0 ? availableProviders : ["anthropic"],
  );
  const usual = defaultsFor(stage, complexity, allowed)[0] ?? SONNET;
  const records = recordsForStage(past, stage).filter((r) =>
    allowed.has(inferProviderFromModel(r.model)),
  );
  const own = records.find((r) => r.model === usual.id);
  const better = betterThan(own, records);
  const chosen = FRONTIER_MODEL_CATALOG.find((m) => m.id === better?.model) ?? usual;
  const swapped = chosen !== usual;
  return {
    stage,
    provider: chosen.provider,
    model: chosen.id,
    basis: swapped || (own && isProven(own)) ? "record" : "catalog",
    reason: swapped
      ? `${describeRecord(better)}; the default ${usual.id}: ${describeRecord(own)}`
      : `the default (${chosen.tier}) for ${stage}/${complexity}: ${describeRecord(own)}`,
    records,
    estimatedCostPer1kOutUsd: chosen.outputUsdPerM / 1000,
  };
}

/**
 * Selects an independent model family to review/red-team patches authored by `authorProvider`
 * to eliminate correlated blind spots across model families.
 */
export function selectCrossFamilyReviewer(
  authorProvider: ModelProvider,
  availableProviders: readonly ModelProvider[],
): CrossFamilyReviewPlan {
  const distinct = availableProviders.filter((p) => p !== authorProvider);
  if (distinct.length > 0) {
    const pick = selectModelForStage("redteam", "L", distinct);
    return {
      authorProvider,
      reviewerProvider: pick.provider,
      reviewerModel: pick.model,
      independentFamily: true,
      rationale: `Cross-family audit: ${pick.provider}/${pick.model} reviews patch authored by ${authorProvider}.`,
    };
  }
  const fallback = selectModelForStage("redteam", "L", [authorProvider]);
  return {
    authorProvider,
    reviewerProvider: fallback.provider,
    reviewerModel: fallback.model,
    independentFamily: false,
    rationale: `Only ${authorProvider} is set up. For a reviewer of another family set SHIPWRIGHT_MULTI_MODEL=1 and OPENAI_API_KEY, GEMINI_API_KEY or SHIPWRIGHT_LOCAL_LLM_URL.`,
  };
}
