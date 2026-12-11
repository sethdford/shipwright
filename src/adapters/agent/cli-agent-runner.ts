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

/**
 * Invokes the `claude` CLI via `ProcessRunner` with F9-filtered `agentEnv()` and `dontAsk`
 * permission mode. Uses `--flag=value` for variadic flags and `--` before the prompt so
 * Commander never swallows the prompt.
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
    const prompt = `${req.instructions}\n\n${wrapUntrusted(req.data)}`;
    const res = await this.invoke({
      prompt,
      model: req.model,
      effort: req.effort,
      maxTurns: 3,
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
      allowedTools: allowed,
      disallowedTools: disallowed,
      timeoutMs: spec.timeoutMs,
    });
  }

  private buildArgv(req: {
    prompt: string;
    model?: string;
    effort?: string;
    maxTurns?: number;
    allowedTools: readonly string[];
    disallowedTools: readonly string[];
  }): string[] {
    const argv = ["claude", "--print", "--output-format=json", "--permission-mode", "dontAsk"];
    if (req.model) argv.push("--model", req.model);
    if (req.effort) argv.push("--effort", req.effort);
    if (req.maxTurns !== undefined) argv.push("--max-turns", String(req.maxTurns));
    if (req.allowedTools.length > 0) argv.push(`--allowedTools=${req.allowedTools.join(",")}`);
    if (req.disallowedTools.length > 0) {
      argv.push(`--disallowedTools=${req.disallowedTools.join(",")}`);
    }
    argv.push("--", req.prompt);
    return argv;
  }

  private async invoke(req: {
    prompt: string;
    cwd?: string;
    model?: string;
    effort?: string;
    maxTurns?: number;
    allowedTools: readonly string[];
    disallowedTools: readonly string[];
    timeoutMs?: number;
  }): Promise<Result<TaskOutcome, AgentFailure>> {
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
    if (out.exitCode !== 0 && !extracted.text) {
      return err({
        kind: "execution",
        message: (out.stderr || out.stdout || `claude exited with ${out.exitCode}`).trim(),
        usage,
      });
    }
    return ok({ summary: extracted.text, usage, turns: 1, sessionId: "" });
  }
}
