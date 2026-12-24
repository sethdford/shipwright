import { inferProviderFromModel, type ModelProvider } from "../../contexts/intelligence";
import type {
  AgentFailure,
  AgentRunner,
  DecideRequest,
  Decision,
  TaskOutcome,
  TaskSpec,
} from "../../shared/kernel/ports";
import { err, type Result } from "../../shared/kernel/result";
import { ZERO_USAGE } from "./agent-failure";

const RETRYABLE_KINDS = new Set<AgentFailure["kind"]>(["transient", "timeout"]);

/** Empty: the provider's own default. */
const OWN_MODEL: Readonly<Record<ModelProvider, string>> = {
  anthropic: "sonnet",
  openai: "",
  google: "",
  local: "",
};

export type ProviderRegistry = Partial<Record<ModelProvider, AgentRunner>>;

/**
 * Multi-provider `AgentRunner` router that dispatches by model prefix (`claude-*`, `gpt-*`,
 * `gemini-*`, `local/*`) and falls back across healthy registered providers on rate-limit or
 * transient outages.
 */
export class MultiModelRouterRunner implements AgentRunner {
  constructor(
    private readonly providers: ProviderRegistry,
    private readonly fallbackOrder: readonly ModelProvider[] = [
      "anthropic",
      "openai",
      "google",
      "local",
    ],
  ) {}

  availableProviders(): ModelProvider[] {
    return this.fallbackOrder.filter((p) => Boolean(this.providers[p]));
  }

  async decide<T>(request: DecideRequest<T>): Promise<Result<Decision<T>, AgentFailure>> {
    return this.firstAnswer(request.model, true, (runner, model) =>
      runner.decide({ ...request, model }),
    );
  }

  /** Only a task that needs no tools can move: the other providers cannot open the checkout. */
  async runTask(spec: TaskSpec): Promise<Result<TaskOutcome, AgentFailure>> {
    return this.firstAnswer(spec.model, spec.allowedTools.length === 0, (runner, model) =>
      runner.runTask({ ...spec, model }),
    );
  }

  private async firstAnswer<T>(
    model: string,
    mayMove: boolean,
    ask: (runner: AgentRunner, model: string) => Promise<Result<T, AgentFailure>>,
  ): Promise<Result<T, AgentFailure>> {
    const primary = inferProviderFromModel(model);
    const others = mayMove ? this.fallbackOrder.filter((p) => p !== primary) : [];
    let last: AgentFailure = {
      kind: "transient",
      message: `No provider is set up for ${model}`,
      usage: ZERO_USAGE,
    };
    for (const provider of [primary, ...others]) {
      const runner = this.providers[provider];
      if (!runner) continue;
      // Another provider does not know this model's name, so it uses its own.
      const res = await ask(runner, provider === primary ? model : OWN_MODEL[provider]);
      if (res.ok) return res;
      last = res.error;
      if (!RETRYABLE_KINDS.has(last.kind)) return res;
    }
    return err(last);
  }
}
