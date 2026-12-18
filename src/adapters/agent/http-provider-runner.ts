import type {
  AgentFailure,
  AgentRunner,
  AgentUsage,
  DecideRequest,
  Decision,
  TaskOutcome,
  TaskSpec,
} from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { ZERO_USAGE } from "./agent-failure";
import { wrapUntrusted } from "./untrusted";

export interface HttpProviderConfig {
  readonly name: string;
  readonly baseUrl: string;
  readonly apiKey?: string;
  readonly defaultModel: string;
  readonly inputUsdPerM?: number;
  readonly outputUsdPerM?: number;
  readonly fetchImpl?: typeof fetch;
}

interface ChatCompletionResponse {
  choices?: Array<{ message?: { content?: string | null } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  id?: string;
}

function estimateUsage(
  raw: ChatCompletionResponse["usage"],
  cfg: HttpProviderConfig,
  durationMs: number,
): AgentUsage {
  const inputTokens = raw?.prompt_tokens ?? 0;
  const outputTokens = raw?.completion_tokens ?? 0;
  const costUsd =
    (inputTokens / 1_000_000) * (cfg.inputUsdPerM ?? 1.5) +
    (outputTokens / 1_000_000) * (cfg.outputUsdPerM ?? 6.0);
  return { inputTokens, outputTokens, costUsd, durationMs };
}

function extractJsonText(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  return fenced ? (fenced[1] ?? "").trim() : trimmed;
}

function failure(
  kind: AgentFailure["kind"],
  message: string,
  usage = ZERO_USAGE,
): Result<never, AgentFailure> {
  return err({ kind, message, usage });
}

function buildChatBody(model: string, system: string, user: string, jsonMode: boolean): string {
  const body: Record<string, unknown> = {
    model,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    temperature: 0,
  };
  if (jsonMode) body.response_format = { type: "json_object" };
  return JSON.stringify(body);
}

/**
 * Provider-agnostic HTTP `AgentRunner` for OpenAI Chat Completions, Gemini OpenAI-compatible
 * endpoints, and local vLLM/Ollama servers. Wraps untrusted text as inert data and never injects
 * repository tokens or privilege-bypass flags (F9 compliant).
 */
export class OpenAiCompatibleAgentRunner implements AgentRunner {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly cfg: HttpProviderConfig) {
    this.fetchImpl = cfg.fetchImpl ?? fetch;
  }

  private async postChat(
    model: string,
    system: string,
    user: string,
    timeoutMs: number,
    jsonMode: boolean,
  ): Promise<Result<{ content: string; usage: AgentUsage; id: string }, AgentFailure>> {
    const started = Date.now();
    const endpoint = `${this.cfg.baseUrl.replace(/\/$/, "")}/chat/completions`;
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.cfg.apiKey) headers.Authorization = `Bearer ${this.cfg.apiKey}`;
    let res: Response;
    try {
      res = await this.fetchImpl(endpoint, {
        method: "POST",
        headers,
        body: buildChatBody(model || this.cfg.defaultModel, system, user, jsonMode),
        signal: AbortSignal.timeout(Math.max(500, timeoutMs)),
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const isTimeout =
        msg.toLowerCase().includes("timeout") || msg.toLowerCase().includes("abort");
      return failure(
        isTimeout ? "timeout" : "transient",
        `${this.cfg.name} request failed: ${msg}`,
      );
    }
    if (res.status === 429) return failure("transient", `${this.cfg.name} rate limited (HTTP 429)`);
    if (res.status === 401 || res.status === 403) {
      return failure("auth", `${this.cfg.name} auth error (HTTP ${res.status})`);
    }
    if (!res.ok) return failure("transient", `${this.cfg.name} HTTP ${res.status}`);
    const parsed = (await res.json()) as ChatCompletionResponse;
    const content = parsed.choices?.[0]?.message?.content ?? "";
    const usage = estimateUsage(parsed.usage, this.cfg, Date.now() - started);
    return ok({ content, usage, id: parsed.id ?? `${this.cfg.name}-${Date.now()}` });
  }

  async decide<T>(request: DecideRequest<T>): Promise<Result<Decision<T>, AgentFailure>> {
    const raw = await this.postChat(
      request.model,
      `${request.instructions}\nRespond strictly with a single valid JSON object matching the requested schema.`,
      wrapUntrusted(request.data),
      request.timeoutMs,
      true,
    );
    if (!raw.ok) return raw;
    if (raw.value.usage.costUsd > request.maxBudgetUsd) {
      return failure(
        "budget",
        `Cost $${raw.value.usage.costUsd.toFixed(4)} exceeded budget $${request.maxBudgetUsd}`,
        raw.value.usage,
      );
    }
    try {
      const obj = JSON.parse(extractJsonText(raw.value.content)) as unknown;
      const checked = request.schema.safeParse(obj);
      if (!checked.success) return failure("schema", checked.error.message, raw.value.usage);
      return ok({ value: checked.data, usage: raw.value.usage });
    } catch (e) {
      return failure("schema", `Invalid JSON from ${this.cfg.name}: ${String(e)}`, raw.value.usage);
    }
  }

  async runTask(spec: TaskSpec): Promise<Result<TaskOutcome, AgentFailure>> {
    const userContent = spec.data ? wrapUntrusted(spec.data) : "Execute task instructions.";
    const raw = await this.postChat(spec.model, spec.prompt, userContent, spec.timeoutMs, false);
    if (!raw.ok) return raw;
    if (raw.value.usage.costUsd > spec.maxBudgetUsd) {
      return failure("budget", `Cost exceeded budget $${spec.maxBudgetUsd}`, raw.value.usage);
    }
    return ok({
      summary: raw.value.content,
      usage: raw.value.usage,
      turns: 1,
      sessionId: raw.value.id,
    });
  }
}
