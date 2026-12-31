/** Thin CLI command for `shipwright model-route`. */

import {
  type CascadeVerifierKind,
  type ComplexityTier,
  configuredProviders,
  decideCascadeStep,
  FRONTIER_MODEL_CATALOG,
  type ModelProvider,
  type PipelineStage,
  planCertifiedCascade,
  recordsForStage,
  runAlgoEvolveCommand,
  selectCrossFamilyReviewer,
  selectModelForStage,
} from "../../contexts/intelligence";
import { optionValue } from "../../shared/kernel/flags";
import { TRIAL_STAGES } from "../../shared/kernel/model-trial";
import { type PastRun, pastRunsHere } from "../../shared/kernel/past-runs";
import { asksForHelp } from "../asks-for-help";
import type { Command, CommandContext } from "../command";

const STAGES = new Set<PipelineStage>(["triage", "plan", "build", "test", "review", "redteam"]);
const TIERS = new Set<ComplexityTier>(["S", "M", "L", "XL"]);
const PROVIDERS = new Set<ModelProvider>(["anthropic", "openai", "google", "local"]);

function numFlag(args: readonly string[], name: string, fallback: number): number {
  const raw = optionValue(args, name);
  const parsed = raw !== undefined ? Number(raw) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseProviders(raw: string | undefined, setUp: ModelProvider[]): ModelProvider[] {
  if (!raw) return setUp;
  return raw
    .split(",")
    .map((s) => s.trim().toLowerCase() as ModelProvider)
    .filter((p) => PROVIDERS.has(p));
}

function renderCatalog(ctx: CommandContext, json: boolean): number {
  if (json) {
    ctx.io.out(`${JSON.stringify({ models: FRONTIER_MODEL_CATALOG }, null, 2)}\n`);
    return 0;
  }
  for (const m of FRONTIER_MODEL_CATALOG) {
    ctx.io.out(
      `${m.provider.padEnd(10)} ${m.id.padEnd(26)} ${m.tier.padEnd(9)} $${m.inputUsdPerM}/$${m.outputUsdPerM} per 1M\n`,
    );
  }
  return 0;
}

function renderCascadeOutput(
  ctx: CommandContext,
  plan: ReturnType<typeof planCertifiedCascade>,
  decision: ReturnType<typeof decideCascadeStep> | undefined,
  json: boolean,
  { samples, escalationRate }: { readonly samples: number; readonly escalationRate: number },
): void {
  if (json) {
    ctx.io.out(`${JSON.stringify(decision ? { plan, decision } : { plan }, null, 2)}\n`);
    return;
  }
  ctx.io.out(
    `CertifiedCascade (${plan.stage}/${plan.tier}): ${plan.fastCandidate.id} -> ${plan.frontierFallback.id}\n`,
  );
  if (samples === 0) {
    ctx.io.out(
      "  Risk: not certified, no run used this model here (or give --cal-samples and --cal-failures)\n",
    );
  } else {
    ctx.io.out(
      `  Clopper-Pearson UCB: ${(plan.conformalUcb * 100).toFixed(2)}% (alpha=${(plan.alpha * 100).toFixed(1)}%, certified=${plan.certifiedRiskBounded})\n`,
    );
  }
  ctx.io.out(
    `  Economics: ${plan.economics.costSavingsFactor}x cost cut, ${plan.economics.latencySpeedupFactor}x latency speedup, if ${(escalationRate * 100).toFixed(1)}% of the answers go on to ${plan.frontierFallback.id}\n`,
  );
  if (decision) ctx.io.out(`  Decision: ${decision.action} -> ${decision.selectedModel}\n`);
}

/** From a published study, until runs with the cheaper model say how often it fails here. */
const ASSUMED_ESCALATION = 0.2233;

function runCascadeSubcommand(
  args: readonly string[],
  ctx: CommandContext,
  stage: PipelineStage,
  tier: ComplexityTier,
  providers: readonly ModelProvider[],
  past: readonly PastRun[],
): number {
  const { fastCandidate } = planCertifiedCascade(stage, tier, providers);
  const record = recordsForStage(past, stage).find((r) => r.model === fastCandidate.id);
  const risk = {
    calFailures: numFlag(args, "--cal-failures", record ? record.runs - record.shipped : 0),
    calSamples: numFlag(args, "--cal-samples", record?.runs ?? 0),
    alpha: numFlag(args, "--alpha", 0.05),
    delta: numFlag(args, "--delta", 0.01),
  };
  const measured = risk.calSamples > 0 ? risk.calFailures / risk.calSamples : ASSUMED_ESCALATION;
  const escalationRate = numFlag(args, "--escalation-rate", measured);
  const plan = planCertifiedCascade(stage, tier, providers, { ...risk, escalationRate });
  const verifierRaw = optionValue(args, "--verifier-passed");
  const decision =
    verifierRaw !== undefined
      ? decideCascadeStep({
          stage,
          tier,
          fastModel: plan.fastCandidate.id,
          frontierModel: plan.frontierFallback.id,
          verifierPassed: verifierRaw === "true" || verifierRaw === "1",
          verifierKind: (optionValue(args, "--verifier") ?? "z3") as CascadeVerifierKind,
          ...risk,
        })
      : undefined;
  renderCascadeOutput(ctx, plan, decision, args.includes("--json"), {
    samples: risk.calSamples,
    escalationRate,
  });
  return 0;
}

const howToLearn = (stage: PipelineStage): string =>
  (TRIAL_STAGES as readonly string[]).includes(stage)
    ? `To learn whether a cheaper model can do it: shipwright optimize propose ${stage} <model>`
    : "This stage checks work, so its model is not tried out on real runs.";

function renderPlan(
  ctx: CommandContext,
  tier: ComplexityTier,
  plan: {
    readonly decision: ReturnType<typeof selectModelForStage>;
    readonly crossFamilyReview: ReturnType<typeof selectCrossFamilyReviewer>;
    readonly notSetUp: readonly ModelProvider[];
  },
  json: boolean,
): void {
  if (json) {
    ctx.io.out(`${JSON.stringify(plan, null, 2)}\n`);
    return;
  }
  const { decision, crossFamilyReview: review, notSetUp } = plan;
  ctx.io.out(`Stage: ${decision.stage} (${tier}) -> ${decision.provider}/${decision.model}\n`);
  ctx.io.out(`Reason: ${decision.reason}\n`);
  ctx.io.out(
    `Cross-family reviewer: ${review.reviewerProvider}/${review.reviewerModel} (independent=${review.independentFamily})\n`,
  );
  if (!review.independentFamily) ctx.io.out(`${review.rationale}\n`);
  if (decision.basis === "catalog") ctx.io.out(`${howToLearn(decision.stage)}\n`);
  if (notSetUp.length > 0) ctx.io.out(`Not set up here: ${notSetUp.join(", ")}\n`);
}

export const modelRouteCommand: Command = {
  name: "model-route",
  aliases: [],
  summary:
    "The model for a stage, by what earlier runs shipped and cost with it; also cascades, AlphaEvolve and a reviewer of another family",
  usage:
    "shipwright model-route [plan|catalog|cascade|evolve] [--stage <stage>] [--tier S|M|L|XL] [--providers anthropic,openai,google,local] [--json]",
  moreFlags: [
    "--cal-failures <n>",
    "--cal-samples <n>",
    "--alpha <n>",
    "--delta <n>",
    "--escalation-rate <n>",
    "--verifier-passed <bool>",
    "--verifier <kind>",
    "--author-provider <name>",
    "--demo",
    "--file <path>",
  ],
  subcommands: ["plan", "catalog", "cascade", "evolve"],
  async run(args, ctx) {
    if (asksForHelp(args)) {
      ctx.io.out(`Usage: ${this.usage}`);
      return 0;
    }
    const json = args.includes("--json");
    const sub = args.find((a) => !a.startsWith("-")) ?? "plan";
    if (sub === "catalog") return renderCatalog(ctx, json);
    if (sub === "evolve") return runAlgoEvolveCommand(args.slice(1), ctx.workspace(), ctx.io);
    const stage = (optionValue(args, "--stage") ?? "build") as PipelineStage;
    const tier = (optionValue(args, "--tier") ?? "M").toUpperCase() as ComplexityTier;
    const setUp = configuredProviders(ctx.env);
    const providers = parseProviders(optionValue(args, "--providers"), setUp);
    const notSetUp = providers.filter((p) => !setUp.includes(p));
    if (!STAGES.has(stage) || !TIERS.has(tier)) {
      ctx.io.err(`Invalid --stage (${stage}) or --tier (${tier})\n`);
      return 2;
    }
    const past = await pastRunsHere(ctx.workspace());
    if (sub === "cascade") return runCascadeSubcommand(args, ctx, stage, tier, providers, past);
    const decision = selectModelForStage(stage, tier, providers, past);
    const author = (optionValue(args, "--author-provider") ?? decision.provider) as ModelProvider;
    const review = selectCrossFamilyReviewer(
      PROVIDERS.has(author) ? author : decision.provider,
      providers,
    );
    const payload = {
      decision,
      crossFamilyReview: review,
      availableProviders: providers,
      notSetUp,
    };
    renderPlan(ctx, tier, payload, json);
    return 0;
  },
};
