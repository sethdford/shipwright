/** Thin CLI command for `shipwright model-route`. */
import {
  type ComplexityTier,
  FRONTIER_MODEL_CATALOG,
  type ModelProvider,
  type PipelineStage,
  selectCrossFamilyReviewer,
  selectModelForStage,
} from "../../contexts/intelligence";
import type { Command } from "../command";

const STAGES = new Set<PipelineStage>(["triage", "plan", "build", "test", "review", "redteam"]);
const TIERS = new Set<ComplexityTier>(["S", "M", "L", "XL"]);
const PROVIDERS = new Set<ModelProvider>(["anthropic", "openai", "google", "local"]);

function flagVal(args: readonly string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : undefined;
}

function parseProviders(raw: string | undefined): ModelProvider[] {
  if (!raw) return ["anthropic", "openai", "google"];
  return raw
    .split(",")
    .map((s) => s.trim().toLowerCase() as ModelProvider)
    .filter((p) => PROVIDERS.has(p));
}

export const modelRouteCommand: Command = {
  name: "model-route",
  aliases: [],
  summary: "ROI-driven multi-model stage router and cross-family adversarial reviewer planner",
  usage:
    "shipwright model-route [plan|catalog] [--stage <stage>] [--tier S|M|L|XL] [--providers anthropic,openai,google,local] [--author-provider anthropic] [--json]",
  async run(args, ctx) {
    const json = args.includes("--json");
    const sub = args.find((a) => !a.startsWith("-")) ?? "plan";
    if (sub === "catalog") {
      if (json) ctx.io.out(`${JSON.stringify({ models: FRONTIER_MODEL_CATALOG }, null, 2)}\n`);
      else {
        for (const m of FRONTIER_MODEL_CATALOG) {
          ctx.io.out(
            `${m.provider.padEnd(10)} ${m.id.padEnd(26)} ${m.tier.padEnd(9)} $${m.inputUsdPerM}/$${m.outputUsdPerM} per 1M\n`,
          );
        }
      }
      return 0;
    }
    const stage = (flagVal(args, "--stage") ?? "build") as PipelineStage;
    const tier = (flagVal(args, "--tier") ?? "M").toUpperCase() as ComplexityTier;
    const providers = parseProviders(flagVal(args, "--providers"));
    if (!STAGES.has(stage) || !TIERS.has(tier)) {
      ctx.io.err(`Invalid --stage (${stage}) or --tier (${tier})\n`);
      return 2;
    }
    const decision = selectModelForStage(stage, tier, providers);
    const author = (flagVal(args, "--author-provider") ?? decision.provider) as ModelProvider;
    const review = selectCrossFamilyReviewer(
      PROVIDERS.has(author) ? author : decision.provider,
      providers,
    );
    const payload = { decision, crossFamilyReview: review, availableProviders: providers };
    if (json) ctx.io.out(`${JSON.stringify(payload, null, 2)}\n`);
    else {
      ctx.io.out(`Stage: ${decision.stage} (${tier}) -> ${decision.provider}/${decision.model}\n`);
      ctx.io.out(`Reason: ${decision.reason}\n`);
      ctx.io.out(
        `Cross-family reviewer: ${review.reviewerProvider}/${review.reviewerModel} (independent=${review.independentFamily})\n`,
      );
    }
    return 0;
  },
};
