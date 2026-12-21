import { z } from "zod";
import { extractClaudeOutput } from "../../contexts/delivery";
import type {
  AgentFailure,
  AgentRunner,
  DecideRequest,
  Decision,
  ProcessRunner,
  TaskOutcome,
  TaskSpec,
} from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { runOrFail } from "../process/run-or-fail";
import { ZERO_USAGE } from "./agent-failure";
import { AGENT_DENIED_TOOLS, scopeAllowedTools } from "./agent-permissions";
import { type AgentEnv, agentEnv } from "./agent-sdk-runner";
import { wrapUntrusted } from "./untrusted";

const DEFAULT_TIMEOUT_MS = 600_000;

interface CliInvokeReq {
  readonly prompt: string;
  readonly cwd?: string;
  readonly model?: string;
  readonly effort?: string;
  readonly maxTurns?: number;
  readonly maxBudgetUsd?: number;
  readonly jsonSchema?: string;
  readonly resumeSessionId?: string;
  readonly allowedTools: readonly string[];
  readonly disallowedTools: readonly string[];
  readonly timeoutMs?: number;
}

const SAFE_SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/**
 * Invokes the `claude` CLI via `ProcessRunner` with F9-filtered `agentEnv()`, `dontAsk`
 * permission mode, user-only `--setting-sources` (#8581), `--strict-mcp-config`, and budget caps.
 * Uses `--flag=value` for variadic/budget flags and `--` before the prompt so Commander never
 * swallows the prompt.
 */
export class CliAgentRunner implements AgentRunner {
  private readonly env: AgentEnv;

  constructor(
    private readonly runner: ProcessRunner,
    parentEnv: Readonly<Record<string, string | undefined>>,
  ) {
    this.env = agentEnv(parentEnv);
  }

  async decide<T>(req: DecideRequest<T>): Promise<Result<Decision<T>, AgentFailure>> {
    let jsonSchema: string | undefined;
    try {
      jsonSchema = JSON.stringify(z.toJSONSchema(req.schema));
    } catch {
      jsonSchema = undefined;
    }
    const prompt = `${req.instructions}\n\n${wrapUntrusted(req.data)}`;
    const res = await this.invoke({
      prompt,
      model: req.model,
      effort: req.effort,
      maxTurns: 3,
      maxBudgetUsd: req.maxBudgetUsd,
      jsonSchema,
      allowedTools: [],
      disallowedTools: [...AGENT_DENIED_TOOLS, "Edit", "Write", "NotebookEdit", "Bash"],
      timeoutMs: req.timeoutMs,
    });
    if (!res.ok) return res;
    try {
      const parsed = req.schema.parse(JSON.parse(res.value.summary));
      return ok({ value: parsed, usage: res.value.usage });
    } catch (cause) {
      return err({
        kind: "schema",
        message: `invalid structured output: ${String(cause)}`,
        usage: res.value.usage,
      });
    }
  }

  async runTask(spec: TaskSpec): Promise<Result<TaskOutcome, AgentFailure>> {
    const prompt = spec.data ? `${spec.prompt}\n\n${wrapUntrusted(spec.data)}` : spec.prompt;
    const allowed = scopeAllowedTools(spec.allowedTools);
    const disallowed = [
      ...AGENT_DENIED_TOOLS,
      ...(spec.allowedTools.length === 0 ? ["Edit", "Write", "NotebookEdit"] : []),
    ];
    return this.invoke({
      prompt,
      cwd: spec.cwd,
      model: spec.model,
      effort: spec.effort,
      maxTurns: spec.maxTurns,
      maxBudgetUsd: spec.maxBudgetUsd,
      resumeSessionId: spec.resumeSessionId,
      allowedTools: allowed,
      disallowedTools: disallowed,
      timeoutMs: spec.timeoutMs,
    });
  }

  private buildArgv(req: CliInvokeReq): string[] {
    const argv = [
      "claude",
      "--print",
      "--output-format=json",
      "--permission-mode",
      "dontAsk",
      "--setting-sources",
      "user",
      "--strict-mcp-config",
    ];
    if (req.resumeSessionId && SAFE_SESSION_ID_RE.test(req.resumeSessionId)) {
      argv.push("--resume", req.resumeSessionId);
    }
    if (req.model) argv.push("--model", req.model);
    if (req.effort) argv.push("--effort", req.effort);
    if (req.maxTurns !== undefined) argv.push("--max-turns", String(req.maxTurns));
    if (req.maxBudgetUsd !== undefined && req.maxBudgetUsd > 0) {
      argv.push(`--max-budget-usd=${req.maxBudgetUsd}`);
    }
    if (req.jsonSchema) argv.push(`--json-schema=${req.jsonSchema}`);
    if (req.allowedTools.length > 0) argv.push(`--allowedTools=${req.allowedTools.join(",")}`);
    if (req.disallowedTools.length > 0) {
      argv.push(`--disallowedTools=${req.disallowedTools.join(",")}`);
    }
    argv.push("--", req.prompt);
    return argv;
  }

  private async invoke(req: CliInvokeReq): Promise<Result<TaskOutcome, AgentFailure>> {
    const out = await runOrFail(this.runner, {
      argv: this.buildArgv(req),
      ...(req.cwd ? { cwd: req.cwd } : {}),
      env: this.env,
      timeoutMs: req.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    });
    if (out.timedOut) {
      return err({ kind: "timeout", message: "claude CLI timed out", usage: ZERO_USAGE });
    }
    const extracted = extractClaudeOutput(out.stdout);
    const usage = {
      inputTokens: extracted.inputTokens,
      outputTokens: extracted.outputTokens,
      costUsd: extracted.costUsd,
      durationMs: 0,
    };
    const sessionId = extracted.sessionId ?? "";
    if (out.exitCode !== 0 && !extracted.text) {
      return err({
        kind: "execution",
        message: (out.stderr || out.stdout || `claude exited with ${out.exitCode}`).trim(),
        usage,
        ...(sessionId ? { sessionId } : {}),
      });
    }
    return ok({ summary: extracted.text, usage, turns: 1, sessionId });
  }
}
