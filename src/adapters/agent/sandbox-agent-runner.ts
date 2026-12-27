import { z } from "zod";
import type {
  AgentFailure,
  AgentFailureKind,
  AgentRunner,
  AgentUsage,
  DecideRequest,
  Decision,
  ProcessResult,
  ProcessRunner,
  TaskOutcome,
  TaskSpec,
} from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { runOrFail } from "../process/run-or-fail";
import { ZERO_USAGE } from "./agent-failure";
import { AGENT_DENIED_TOOLS, scopeAllowedTools } from "./agent-permissions";
import { jsonSchemaOf } from "./json-schema";
import { buildExecutionArgv } from "./sandbox-argv";
import { type SandboxConfig, sanitizeSandboxEnv, type WorkspaceMount } from "./sandbox-policy";
import { meterStream } from "./spend-meter";
import { wrapUntrusted } from "./untrusted";

const RawResult = z.object({
  type: z.string().optional(),
  subtype: z.string().optional(),
  is_error: z.boolean().optional(),
  stop_reason: z.string().nullable().optional(),
  result: z.string().optional(),
  structured_output: z.unknown().optional(),
  total_cost_usd: z.number().nonnegative().optional(),
  num_turns: z.number().int().nonnegative().optional(),
  session_id: z.string().optional(),
  usage: z
    .object({
      input_tokens: z.number().int().nonnegative().optional(),
      output_tokens: z.number().int().nonnegative().optional(),
      cache_read_input_tokens: z.number().int().nonnegative().optional(),
      cache_creation_input_tokens: z.number().int().nonnegative().optional(),
    })
    .optional(),
});
type ParsedOutput = z.infer<typeof RawResult>;

function parseOutput(stdout: string): ParsedOutput | null {
  let latest: ParsedOutput | null = null;
  for (const raw of stdout.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    try {
      const p = RawResult.safeParse(JSON.parse(line));
      if (p.success && (p.data.type === "result" || p.data.type === undefined)) latest = p.data;
    } catch {
      // Ignore non-JSON preamble lines.
    }
  }
  return latest;
}

function toUsage(out: ParsedOutput, durationMs: number): AgentUsage {
  const u = out.usage;
  return {
    costUsd: out.total_cost_usd ?? 0,
    inputTokens:
      (u?.input_tokens ?? 0) +
      (u?.cache_read_input_tokens ?? 0) +
      (u?.cache_creation_input_tokens ?? 0),
    outputTokens: u?.output_tokens ?? 0,
    durationMs,
  };
}

function classifyKind(out: ParsedOutput | null, proc: ProcessResult): AgentFailureKind {
  if (proc.timedOut) return "timeout";
  if (out?.stop_reason === "refusal") return "refusal";
  if (out?.stop_reason === "max_tokens") return "truncated";
  if (out?.stop_reason === "schema_enforcement_failed") return "schema";
  if (out?.subtype === "error_max_budget_usd") return "budget";
  if (out?.subtype === "error_max_turns") return "max_turns";
  if (out?.subtype === "error_max_structured_output_retries") return "schema";
  const text = `${out?.result ?? ""} ${proc.stderr}`;
  if (/401|authentication_error|invalid api key|please run \/login/i.test(text)) return "auth";
  if (/429|529|rate_limit|overloaded|ETIMEDOUT|ECONNRESET/i.test(text)) return "transient";
  return "execution";
}

function toFailure(out: ParsedOutput | null, proc: ProcessResult, usage: AgentUsage): AgentFailure {
  const kind = classifyKind(out, proc);
  const message = proc.timedOut
    ? "sandboxed agent timed out"
    : out?.result?.trim() || proc.stderr.trim() || `sandbox exited with code ${proc.exitCode}`;
  return {
    kind,
    message,
    usage,
    ...(out?.session_id ? { sessionId: out.session_id } : {}),
  };
}

const isSuccess = (out: ParsedOutput | null, proc: ProcessResult): out is ParsedOutput =>
  !proc.timedOut &&
  proc.exitCode === 0 &&
  out !== null &&
  out.is_error !== true &&
  out.stop_reason !== "refusal" &&
  out.stop_reason !== "max_tokens" &&
  out.stop_reason !== "schema_enforcement_failed" &&
  (out.subtype === undefined || out.subtype === "success");

function buildDecideArgv<T>(claude: string, req: DecideRequest<T>, schemaJson: string): string[] {
  return [
    claude,
    "-p",
    "--output-format=stream-json",
    "--verbose",
    "--permission-mode",
    "dontAsk",
    "--model",
    req.model,
    "--effort",
    req.effort,
    "--max-turns",
    "3",
    "--max-budget-usd",
    String(req.maxBudgetUsd),
    "--tools",
    "",
    "--strict-mcp-config",
    "--no-session-persistence",
    "--system-prompt",
    req.instructions,
    "--json-schema",
    schemaJson,
  ];
}

const SAFE_SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

function buildTaskArgv(claude: string, spec: TaskSpec): string[] {
  const allowed = scopeAllowedTools(spec.allowedTools);
  const resume =
    spec.resumeSessionId && SAFE_SESSION_ID_RE.test(spec.resumeSessionId)
      ? ["--resume", spec.resumeSessionId]
      : [];
  return [
    claude,
    "-p",
    "--output-format=stream-json",
    "--verbose",
    "--permission-mode",
    "dontAsk",
    "--setting-sources",
    "user",
    ...resume,
    "--model",
    spec.model,
    "--effort",
    spec.effort,
    "--max-turns",
    String(spec.maxTurns),
    "--max-budget-usd",
    String(spec.maxBudgetUsd),
    "--strict-mcp-config",
    ...(allowed.length > 0 ? ["--allowedTools", allowed.join(",")] : ["--tools", ""]),
    "--disallowedTools",
    AGENT_DENIED_TOOLS.join(","),
  ];
}

/**
 * ADR-0006 non-root, read-only, network-isolated `AgentRunner` adapter (#8819).
 * Executes agent calls inside a container (`docker`/`podman`) or Linux `bwrap` namespace
 * via `ProcessRunner`, with scrubbed allowlisted env and isolated `/tmp` home.
 */
export class SandboxAgentRunner implements AgentRunner {
  constructor(
    private readonly runner: ProcessRunner,
    private readonly config: SandboxConfig,
    private readonly parentEnv: Readonly<Record<string, string | undefined>>,
    private readonly now: () => number = () => Date.now(),
  ) {}

  async decide<T>(req: DecideRequest<T>): Promise<Result<Decision<T>, AgentFailure>> {
    let schemaJson: string;
    try {
      schemaJson = JSON.stringify(jsonSchemaOf(req.schema));
    } catch (e) {
      return err({
        kind: "schema",
        message: `schema has no JSON Schema: ${String(e)}`,
        usage: ZERO_USAGE,
      });
    }
    const inner = buildDecideArgv(this.config.claudeBin ?? "claude", req, schemaJson);
    const exec = await this.invoke(inner, wrapUntrusted(req.data), req.timeoutMs);
    if (!exec.ok) return exec;
    const { out, usage } = exec.value;
    const parsed = req.schema.safeParse(out.structured_output ?? safeJsonParse(out.result));
    if (!parsed.success) {
      return err({
        kind: "schema",
        message: parsed.error.message,
        usage,
        ...(out.session_id ? { sessionId: out.session_id } : {}),
      });
    }
    return ok({ value: parsed.data, usage });
  }

  async runTask(spec: TaskSpec): Promise<Result<TaskOutcome, AgentFailure>> {
    if (spec.signal?.aborted) {
      return err({ kind: "aborted", message: "agent call aborted", usage: ZERO_USAGE });
    }
    const inner = buildTaskArgv(this.config.claudeBin ?? "claude", spec);
    const stdin = spec.data ? `${spec.prompt}\n\n${wrapUntrusted(spec.data)}` : spec.prompt;
    const mount: WorkspaceMount = {
      cwd: spec.cwd,
      readOnly: this.config.readOnlyWorkspace === true,
    };
    const exec = await this.invoke(inner, stdin, spec.timeoutMs, mount, spec.signal);
    if (!exec.ok) return exec;
    const { out, usage } = exec.value;
    return ok({
      summary: out.result ?? "",
      usage,
      turns: out.num_turns ?? 1,
      sessionId: out.session_id ?? "",
    });
  }

  private async invoke(
    innerArgv: readonly string[],
    stdin: string,
    timeoutMs: number,
    workspace?: WorkspaceMount,
    signal?: AbortSignal,
  ): Promise<Result<{ readonly out: ParsedOutput; readonly usage: AgentUsage }, AgentFailure>> {
    const startedAt = this.now();
    const env = sanitizeSandboxEnv(this.parentEnv);
    const argv = buildExecutionArgv(this.config, innerArgv, env, this.parentEnv, workspace);
    if (!argv.ok) {
      return err({ kind: "execution", message: argv.error, usage: ZERO_USAGE });
    }
    const proc = await runOrFail(this.runner, {
      argv: argv.value,
      stdin,
      env,
      timeoutMs,
      ...(signal ? { abort: signal } : {}),
    });
    const out = parseOutput(proc.stdout);
    const durationMs = Math.max(0, this.now() - startedAt);
    const usage = out
      ? toUsage(out, durationMs)
      : { ...meterStream(proc.stdout).spent(), durationMs };
    if (!isSuccess(out, proc)) return err(toFailure(out, proc, usage));
    return ok({ out, usage });
  }
}

function safeJsonParse(text: string | undefined): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
