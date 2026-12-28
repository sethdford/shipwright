import {
  type ModelUsage,
  type Options,
  query,
  type SDKAssistantMessageError,
  type SDKMessage,
  type SDKResultMessage,
} from "@anthropic-ai/claude-agent-sdk";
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
import { type Collected, failure, ZERO_USAGE } from "./agent-failure";
import {
  AGENT_DENIED_TOOLS,
  AGENT_SETTING_SOURCES,
  AGENT_SETTINGS,
  sandboxFor,
  scopeAllowedTools,
} from "./agent-permissions";
import { jsonSchemaOf } from "./json-schema";
import { withOwnTempFolder } from "./own-temp-folder";
import { assertAgentOptions } from "./privilege-guard";
import { readProjectMemory } from "./project-memory";
import { SpendMeter } from "./spend-meter";
import { armGuard, type GuardTimers, REAL_TIMERS } from "./timeout-guard";
import { makeBuildCaches, TOOLCHAIN_VARS } from "./toolchains";
import { wrapUntrusted } from "./untrusted";

export type QueryFn = (args: { prompt: string; options: Options }) => AsyncIterable<SDKMessage>;
export type AgentEnv = Readonly<Record<string, string>>;
type Success = SDKResultMessage & { subtype: "success" };

// Mirrors the allowlist in scripts/lib/agent-exec.sh (keep the two in step). Proxy values may embed
// credentials (http://user:pass@proxy): those are proxy credentials, not GitHub ones, and the agent
// needs them to reach the API from behind a proxy.
const ENV_ALLOWLIST = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TERM",
  "TZ",
  "TMPDIR",
  "LANG",
  "CI",
  "XDG_CONFIG_HOME",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CONFIG_DIR",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "AWS_REGION",
  "AWS_PROFILE",
  "CLOUD_ML_REGION",
  "ANTHROPIC_VERTEX_PROJECT_ID",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
  "https_proxy",
  "http_proxy",
  "no_proxy",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  ...TOOLCHAIN_VARS,
] as const;

// AWS secret material only when Bedrock is the selected provider (CLAUDE_CODE_USE_BEDROCK=1).
const BEDROCK_CREDENTIAL_ALLOWLIST = [
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
] as const;

/** Builds the child-process environment from an allowlist; nothing else leaks to the agent. */
export function agentEnv(source: Record<string, string | undefined>): AgentEnv {
  const env: Record<string, string> = {};
  const keys: readonly string[] =
    source.CLAUDE_CODE_USE_BEDROCK === "1"
      ? [...ENV_ALLOWLIST, ...BEDROCK_CREDENTIAL_ALLOWLIST]
      : ENV_ALLOWLIST;
  for (const key of keys) {
    const value = source[key];
    if (value !== undefined) env[key] = value;
  }
  env.CLAUDE_AGENT_SDK_CLIENT_APP = "shipwright";
  // As in scripts/lib/test-gate-env.sh: an agent's `pnpm test` cannot install packages first.
  env.pnpm_config_verify_deps_before_run = "false";
  // Turbo would hide the line above, and where pnpm is, from the scripts that it starts.
  env.TURBO_ENV_MODE = "loose";
  return env;
}

async function collect(stream: AsyncIterable<SDKMessage>): Promise<Collected> {
  let result: SDKResultMessage | undefined;
  let assistantError: SDKAssistantMessageError | undefined;
  const meter = new SpendMeter();
  try {
    for await (const message of stream) {
      meter.add(message);
      if (message.type === "result") result = message;
      else if (message.type === "assistant" && message.parent_tool_use_id === null) {
        // Only the final top-level turn counts: subagent errors and recovered errors are noise.
        assistantError = message.error;
      }
    }
  } catch (thrown) {
    // Single-shot query() throws after yielding an error result; keep both.
    return { result, assistantError, thrown, spent: meter.spent(), context: meter.context() };
  }
  const context = meter.context(result?.modelUsage);
  return { result, assistantError, spent: meter.spent(), context };
}

export function tokensOf(r: SDKResultMessage): { input: number; output: number } {
  const models: ModelUsage[] = Object.values(r.modelUsage ?? {});
  if (models.length > 0) {
    return models.reduce(
      (t, m) => ({
        input:
          t.input +
          (m.inputTokens ?? 0) +
          (m.cacheReadInputTokens ?? 0) +
          (m.cacheCreationInputTokens ?? 0),
        output: t.output + (m.outputTokens ?? 0),
      }),
      { input: 0, output: 0 },
    );
  }
  const u = r.usage;
  return {
    input:
      (u?.input_tokens ?? 0) +
      (u?.cache_read_input_tokens ?? 0) +
      (u?.cache_creation_input_tokens ?? 0),
    output: u?.output_tokens ?? 0,
  };
}

function usageOf({ result: r, spent, context }: Collected, startedAt: number): AgentUsage {
  const durationMs = Date.now() - startedAt;
  if (!r) return { ...(spent ?? ZERO_USAGE), durationMs };
  const t = tokensOf(r);
  return {
    costUsd: r.total_cost_usd ?? 0,
    inputTokens: t.input,
    outputTokens: t.output,
    durationMs,
    ...context,
  };
}

export function isCleanSuccess(r: SDKResultMessage | undefined): r is Success {
  return (
    r?.subtype === "success" &&
    !r.is_error &&
    r.stop_reason !== "refusal" &&
    r.stop_reason !== "max_tokens" &&
    r.stop_reason !== "schema_enforcement_failed"
  );
}

export class AgentSdkRunner implements AgentRunner {
  constructor(
    private readonly env: AgentEnv,
    private readonly queryFn: QueryFn = query,
    private readonly timers: GuardTimers = REAL_TIMERS,
  ) {}

  async decide<T>(req: DecideRequest<T>): Promise<Result<Decision<T>, AgentFailure>> {
    let schema: Record<string, unknown>;
    try {
      schema = jsonSchemaOf(req.schema);
    } catch (e) {
      return err({
        kind: "schema",
        message: `schema has no JSON Schema form: ${String(e)}`,
        usage: ZERO_USAGE,
      });
    }
    const run = await this.execute(wrapUntrusted(req.data), req.timeoutMs, undefined, {
      model: req.model,
      effort: req.effort,
      systemPrompt: req.instructions,
      permissionMode: "dontAsk",
      tools: [],
      allowedTools: [],
      strictMcpConfig: true,
      settingSources: [],
      persistSession: false,
      maxTurns: 3,
      maxBudgetUsd: req.maxBudgetUsd,
      outputFormat: { type: "json_schema", schema },
    });
    if (!run.ok) return run;
    const { result, usage } = run.value;
    const parsed = req.schema.safeParse(result.structured_output);
    if (!parsed.success) {
      return err({
        kind: "schema",
        message: parsed.error.message,
        usage,
        sessionId: result.session_id,
      });
    }
    return ok({ value: parsed.data, usage });
  }

  async runTask(spec: TaskSpec): Promise<Result<TaskOutcome, AgentFailure>> {
    const prompt = spec.data ? `${spec.prompt}\n\n${wrapUntrusted(spec.data)}` : spec.prompt;
    if (spec.cwd) makeBuildCaches(this.env, spec.cwd);
    // Policy (agent-permissions.ts, mirrors config/agent-permissions.json): inline settings with hooks off
    // and the permissions block, the Bash sandbox, dontAsk, and settingSources ["user"], so the repo's
    // agent-writable .claude/settings*.json is never loaded (#8581). The project memory (CLAUDE.md,
    // AGENTS.md, .claude/rules) is passed as systemPrompt.append, which is what the project scope gave before.
    // persistSession stays on so max_turns/budget runs can be resumed; that needs HOME in env.
    const memory = await readProjectMemory(spec.cwd, spec.memoryRef);
    const run = await this.execute(prompt, spec.timeoutMs, spec.signal, {
      model: spec.model,
      effort: spec.effort,
      cwd: spec.cwd,
      permissionMode: "dontAsk",
      allowedTools: scopeAllowedTools(spec.allowedTools),
      disallowedTools: [...AGENT_DENIED_TOOLS],
      settings: AGENT_SETTINGS,
      sandbox: sandboxFor(spec.allowedTools, this.env),
      strictMcpConfig: true,
      settingSources: [...AGENT_SETTING_SOURCES],
      ...(memory
        ? { systemPrompt: { type: "preset", preset: "claude_code", append: memory } }
        : {}),
      maxTurns: spec.maxTurns,
      maxBudgetUsd: spec.maxBudgetUsd,
      ...(spec.resumeSessionId ? { resume: spec.resumeSessionId } : {}),
    });
    if (!run.ok) return run;
    const { result, usage } = run.value;
    return ok({
      summary: result.result,
      usage,
      turns: result.num_turns,
      sessionId: result.session_id,
    });
  }

  private async execute(
    prompt: string,
    timeoutMs: number,
    signal: AbortSignal | undefined,
    options: Options,
  ): Promise<Result<{ result: Success; usage: AgentUsage }, AgentFailure>> {
    const startedAt = Date.now();
    if (signal?.aborted) {
      return err({ kind: "aborted", message: "agent call aborted", usage: ZERO_USAGE });
    }
    const guard = armGuard(timeoutMs, signal, this.timers);
    try {
      // The object query() receives is the one assertAgentOptions() checks (meta-tested in
      // tools/arch/meta.test.ts), so no option can reach the SDK unchecked.
      // A frozen, flat copy: nothing the runner sets after the check can change what query() receives.
      const collected = await withOwnTempFolder<Collected>(async (folder) => {
        // The call can be stopped while the folder is made, and a query started then may never hear it.
        if (guard.controller.signal.aborted) return {};
        const sdkOptions: Options = Object.freeze({
          ...options,
          env: Object.freeze({ ...this.env, CLAUDE_CODE_TMPDIR: folder }),
          abortController: guard.controller,
        });
        assertAgentOptions(sdkOptions);
        return collect(this.queryFn({ prompt, options: sdkOptions }));
      });
      const usage = usageOf(collected, startedAt);
      if (isCleanSuccess(collected.result)) return ok({ result: collected.result, usage });
      const { timedOut } = guard;
      return err(failure(collected, usage, guard.controller.signal.aborted && !timedOut, timedOut));
    } finally {
      guard.dispose();
    }
  }
}
