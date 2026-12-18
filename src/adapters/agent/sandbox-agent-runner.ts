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
import { buildMicroVmArgv, type MicroVmBackend } from "./microvm-sandbox";
import {
  buildSandboxArgv,
  type SandboxConfig,
  sanitizeSandboxEnv,
  type WorkspaceMount,
} from "./sandbox-policy";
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

function toUsage(out: ParsedOutput | null, durationMs: number): AgentUsage {
  if (!out) return { ...ZERO_USAGE, durationMs };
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
  (out.subtype === undefined || out.subtype === "success");

function buildDecideArgv<T>(claude: string, req: DecideRequest<T>, schemaJson: string): string[] {
  return [
    claude,
    "-p",
    "--output-format",
    "json",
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

function buildTaskArgv(claude: string, spec: TaskSpec): string[] {
  const allowed = scopeAllowedTools(spec.allowedTools);
  return [
    claude,
    "-p",
    "--output-format",
    "json",
    "--permission-mode",
    "dontAsk",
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
      schemaJson = JSON.stringify(z.toJSONSchema(req.schema));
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
    const exec = await this.invoke(inner, stdin, spec.timeoutMs, mount);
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
    });
    const out = parseOutput(proc.stdout);
    const usage = toUsage(out, Math.max(0, this.now() - startedAt));
    if (!isSuccess(out, proc)) return err(toFailure(out, proc, usage));
    return ok({ out, usage });
  }
}

function isMicroVmBackend(b: SandboxConfig["backend"]): b is MicroVmBackend {
  return b === "gvisor" || b === "kata" || b === "firecracker";
}

function parseMemoryMb(raw: string | undefined): number {
  if (!raw) return 2048;
  const m = /^(\d+)([kmg])?$/i.exec(raw.trim());
  if (!m) return 2048;
  const n = Number(m[1]);
  const u = (m[2] ?? "m").toLowerCase();
  const mb = u === "g" ? n * 1024 : u === "k" ? Math.ceil(n / 1024) : n;
  return Math.max(256, Math.min(65536, mb));
}

function buildExecutionArgv(
  cfg: SandboxConfig,
  innerArgv: readonly string[],
  env: Record<string, string>,
  parentEnv: Readonly<Record<string, string | undefined>>,
  workspace?: WorkspaceMount,
): Result<string[], string> {
  if (!isMicroVmBackend(cfg.backend)) {
    return buildSandboxArgv(cfg, innerArgv, env, workspace);
  }
  return buildMicroVmArgv(
    {
      backend: cfg.backend,
      image: cfg.image ?? "",
      uid: cfg.uid,
      gid: cfg.gid,
      vcpus: 2,
      memoryMb: parseMemoryMb(cfg.memoryLimit),
      pidsLimit: cfg.pidsLimit ?? 256,
      readOnlyRoot: true,
      network: "none",
      workspaceCwd: workspace?.cwd ?? "/tmp",
      readOnlyWorkspace: workspace?.readOnly ?? cfg.readOnlyWorkspace,
      ...(cfg.runtimeBin ? { runtimeBin: cfg.runtimeBin } : {}),
    },
    innerArgv,
    parentEnv,
  );
}

function safeJsonParse(text: string | undefined): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
