import { z } from "zod";
import {
  inferProviderFromModel,
  type ModelProvider,
  selectCrossFamilyReviewer,
} from "../../contexts/intelligence";
import type {
  AgentFailure,
  AgentRunner,
  DecideRequest,
  Decision,
  TaskOutcome,
  TaskSpec,
} from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { ZERO_USAGE } from "./agent-failure";

const RETRYABLE_KINDS = new Set<AgentFailure["kind"]>(["transient", "timeout"]);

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

  private candidatesFor(model: string): Array<{ provider: ModelProvider; runner: AgentRunner }> {
    const primary = inferProviderFromModel(model);
    const ordered = [primary, ...this.fallbackOrder.filter((p) => p !== primary)];
    const out: Array<{ provider: ModelProvider; runner: AgentRunner }> = [];
    for (const provider of ordered) {
      const runner = this.providers[provider];
      if (runner) out.push({ provider, runner });
    }
    return out;
  }

  async decide<T>(request: DecideRequest<T>): Promise<Result<Decision<T>, AgentFailure>> {
    const list = this.candidatesFor(request.model);
    if (list.length === 0) {
      return err({
        kind: "transient",
        message: "No AgentRunner providers configured",
        usage: ZERO_USAGE,
      });
    }
    let lastErr: AgentFailure = {
      kind: "transient",
      message: "No providers attempted",
      usage: ZERO_USAGE,
    };
    for (const { runner } of list) {
      const res = await runner.decide(request);
      if (res.ok) return res;
      lastErr = res.error;
      if (!RETRYABLE_KINDS.has(res.error.kind)) return res;
    }
    return err(lastErr);
  }

  async runTask(spec: TaskSpec): Promise<Result<TaskOutcome, AgentFailure>> {
    const list = this.candidatesFor(spec.model);
    if (list.length === 0) {
      return err({
        kind: "transient",
        message: "No AgentRunner providers configured",
        usage: ZERO_USAGE,
      });
    }
    let lastErr: AgentFailure = {
      kind: "transient",
      message: "No providers attempted",
      usage: ZERO_USAGE,
    };
    for (const { runner } of list) {
      const res = await runner.runTask(spec);
      if (res.ok) return res;
      lastErr = res.error;
      if (!RETRYABLE_KINDS.has(res.error.kind)) return res;
    }
    return err(lastErr);
  }
}

const AdversarialReviewSchema = z.object({
  approved: z.boolean(),
  severity: z.enum(["none", "low", "medium", "high", "critical"]),
  findings: z.array(z.string()),
  summary: z.string(),
});

export interface CrossModelReviewVerdict {
  readonly approved: boolean;
  readonly severity: "none" | "low" | "medium" | "high" | "critical";
  readonly findings: readonly string[];
  readonly summary: string;
  readonly authorProvider: ModelProvider;
  readonly reviewerProvider: ModelProvider;
  readonly reviewerModel: string;
  readonly independentFamily: boolean;
}

/**
 * Runs a cross-family adversarial review where a distinct model family audits a candidate patch
 * authored by `authorProvider`.
 */
export async function runCrossModelAdversarialReview(
  input: {
    readonly authorProvider: ModelProvider;
    readonly diffText: string;
    readonly maxBudgetUsd?: number;
    readonly timeoutMs?: number;
  },
  router: MultiModelRouterRunner,
): Promise<Result<CrossModelReviewVerdict, AgentFailure>> {
  const plan = selectCrossFamilyReviewer(input.authorProvider, router.availableProviders());
  const res = await router.decide({
    instructions:
      "You are an independent adversarial code reviewer. Inspect the unified diff for security bugs, silent regressions, missing edge cases, and test-gaming. Return JSON {approved, severity, findings, summary}.",
    data: input.diffText,
    schema: AdversarialReviewSchema,
    model: plan.reviewerModel,
    effort: "high",
    maxBudgetUsd: input.maxBudgetUsd ?? 0.5,
    timeoutMs: input.timeoutMs ?? 30_000,
  });
  if (!res.ok) return res;
  return ok({
    ...res.value.value,
    authorProvider: plan.authorProvider,
    reviewerProvider: plan.reviewerProvider,
    reviewerModel: plan.reviewerModel,
    independentFamily: plan.independentFamily,
  });
}
