/** The model providers beside Claude (`SHIPWRIGHT_MULTI_MODEL=1` and a key), and the reviewer they give. */
import type { SecondReviewer } from "../../contexts/delivery";
import {
  configuredProviders,
  FRONTIER_MODEL_CATALOG,
  inferProviderFromModel,
  type ModelProvider,
  selectCrossFamilyReviewer,
} from "../../contexts/intelligence";
import type { AgentRunner } from "../../shared/kernel/ports";
import { err } from "../../shared/kernel/result";
import { ZERO_USAGE } from "./agent-failure";
import { OpenAiCompatibleAgentRunner } from "./http-provider-runner";

export type OtherProvider = Exclude<ModelProvider, "anthropic">;
type Env = Readonly<Record<string, string | undefined>>;

const set = (value: string | undefined): string | undefined => value?.trim() || undefined;

const strongestOf = (provider: OtherProvider): string =>
  selectCrossFamilyReviewer("anthropic", [provider]).reviewerModel;

const ADDRESS: Readonly<Record<OtherProvider, (env: Env) => { url: string; key?: string }>> = {
  openai: (env) => ({
    url: set(env.OPENAI_BASE_URL) ?? "https://api.openai.com/v1",
    key: set(env.OPENAI_API_KEY),
  }),
  google: (env) => ({
    url: set(env.GEMINI_BASE_URL) ?? "https://generativelanguage.googleapis.com/v1beta/openai",
    key: set(env.GEMINI_API_KEY),
  }),
  local: (env) => ({ url: set(env.SHIPWRIGHT_LOCAL_LLM_URL) ?? "" }),
};

/** The names of the others that these settings reach. */
export const otherProviders = (env: Env): readonly OtherProvider[] =>
  configuredProviders(env).filter((name) => name !== "anthropic");

const defaultModel = (name: OtherProvider, env: Env): string =>
  (name === "local" && set(env.SHIPWRIGHT_LOCAL_LLM_MODEL)) || strongestOf(name);

const FREE = { inputUsdPerM: 0, outputUsdPerM: 0 };

export function providerRunner(
  name: OtherProvider,
  env: Env,
  model = defaultModel(name, env),
): AgentRunner {
  const { url, key } = ADDRESS[name](env);
  const inCatalog = (id: string) => FRONTIER_MODEL_CATALOG.find((entry) => entry.id === id);
  // A model without a listed price is counted as the company's dearest, so a budget never runs over.
  const { inputUsdPerM, outputUsdPerM } =
    (name === "local" ? undefined : (inCatalog(model) ?? inCatalog(strongestOf(name)))) ?? FREE;
  return new OpenAiCompatibleAgentRunner({
    ...{ name, baseUrl: url, apiKey: key, defaultModel: model },
    ...{ inputUsdPerM, outputUsdPerM },
  });
}

/** Answers every call with the same reason, so that a wrong setting is told where it is needed. */
function unusable(message: string): AgentRunner {
  const answer = async () => err({ kind: "auth" as const, message, usage: ZERO_USAGE });
  return { decide: answer, runTask: answer };
}

/** A reviewer whose blind spots are not Claude's: a model of another company, when one is set up. */
export function secondReviewerOf(env: Env): SecondReviewer | null {
  const others = otherProviders(env);
  const required = env.SHIPWRIGHT_ALLOW_CORRELATED_REVIEW !== "1";
  const wanted = set(env.SHIPWRIGHT_REVIEW_MODEL);
  if (wanted) {
    // A server of one's own gives its models any name, so an unknown name is meant for it.
    const inferred = inferProviderFromModel(wanted);
    const name = inferred === "anthropic" ? "local" : inferred;
    const agent = others.includes(name)
      ? providerRunner(name, env, wanted)
      : unusable(
          `SHIPWRIGHT_REVIEW_MODEL=${wanted} needs SHIPWRIGHT_MULTI_MODEL=1 and ${name} set up`,
        );
    return { agent, model: wanted, required };
  }
  const { reviewerProvider, independentFamily } = selectCrossFamilyReviewer("anthropic", others);
  if (!independentFamily || reviewerProvider === "anthropic") return null;
  const model = defaultModel(reviewerProvider, env);
  return { agent: providerRunner(reviewerProvider, env, model), model, required };
}
