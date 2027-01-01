import type { SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import { extractClaudeOutput } from "../../contexts/delivery";
import type {
  AgentFailure,
  AgentRunner,
  DecideRequest,
  Decision,
  ProcessResult,
  ProcessRunner,
  TaskOutcome,
  TaskSpec,
} from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { runOrFail } from "../process/run-or-fail";
import { classifyText, failure } from "./agent-failure";
import { gitIdentityEnv } from "./agent-git-identity";
import {
  AGENT_DENIED_TOOLS,
  AGENT_SETTINGS,
  sandboxFor,
  scopeAllowedTools,
} from "./agent-permissions";
import { type AgentEnv, agentEnv, isCleanSuccess, tokensOf } from "./agent-sdk-runner";
import { jsonSchemaOf } from "./json-schema";
import { withOwnTempFolder } from "./own-temp-folder";
import { readProjectMemory } from "./project-memory";
import { isMessageStream, meterStream } from "./spend-meter";
import { wrapInSrt } from "./srt-sandbox";
import { wrapUntrusted } from "./untrusted";

const DEFAULT_TIMEOUT_MS = 600_000;

interface CliInvokeReq {
  readonly prompt: string;
  readonly cwd?: string;
  readonly model?: string;
  readonly fallbackModel?: string;
  readonly effort?: string;
  readonly maxTurns?: number;
  readonly maxBudgetUsd?: number;
  readonly jsonSchema?: string;
  readonly resumeSessionId?: string;
  /** The repository's own instructions, which `--setting-sources user` leaves out. */
  readonly memory?: string;
  readonly allowedTools: readonly string[];
  readonly disallowedTools: readonly string[];
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface CliAgentOptions {
  /** Runs the whole CLI process under `srt`, not only its Bash commands. */
  readonly srt?: boolean;
  readonly platform?: NodeJS.Platform;
  /** Gets everything that a call printed. */
  readonly keep?: (stream: string) => void;
}

const SAFE_SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/** A call that ended without its last message: what it used is only in the messages before. */
function unfinished(out: ProcessResult): AgentFailure {
  const usage = meterStream(out.stdout).spent();
  if (out.timedOut) return { kind: "timeout", message: "claude CLI timed out", usage };
  const message = out.stderr.trim() || `claude ended without an answer (exit ${out.exitCode})`;
  return { kind: classifyText(message), message, usage };
}

/**
 * Invokes the `claude` CLI via `ProcessRunner` with F9-filtered `agentEnv()`, `dontAsk`
 * permission mode, user-only `--setting-sources` (#8581), `--strict-mcp-config`, and budget caps.
 * `--settings` carries the agent policy, hooks off and the Bash sandbox included, above user settings.
 * The repository's CLAUDE.md, AGENTS.md and rules go in by `--append-system-prompt`, as in `AgentSdkRunner`.
 * Uses `--flag=value` for variadic/budget flags and `--` before the prompt so Commander never
 * swallows the prompt.
 */
export class CliAgentRunner implements AgentRunner {
  private readonly env: AgentEnv;
  private readonly nested: boolean;

  constructor(
    private readonly runner: ProcessRunner,
    parentEnv: Readonly<Record<string, string | undefined>>,
    private readonly opts: CliAgentOptions = {},
  ) {
    this.env = agentEnv(parentEnv);
    // macOS cannot start a sandbox inside another; there srt alone holds the agent's Bash commands.
    this.nested = !(opts.srt && (opts.platform ?? process.platform) === "darwin");
  }

  private settingsFor(allowedTools: readonly string[]): string {
    // What a call may use comes from its own --allowedTools, so the policy's allow list is left out:
    // it would hand a read-only call Edit and Bash.
    const { allow: _allow, ...permissions } = AGENT_SETTINGS.permissions ?? {};
    const sandbox = this.nested ? sandboxFor(allowedTools, this.env) : { enabled: false };
    return JSON.stringify({ ...AGENT_SETTINGS, permissions, sandbox });
  }

  async decide<T>(req: DecideRequest<T>): Promise<Result<Decision<T>, AgentFailure>> {
    let jsonSchema: string | undefined;
    try {
      jsonSchema = JSON.stringify(jsonSchemaOf(req.schema));
    } catch {
      jsonSchema = undefined;
    }
    const prompt = `${req.instructions}\n\n${wrapUntrusted(req.data)}`;
    const res = await this.invoke({
      prompt,
      model: req.model,
      fallbackModel: req.fallbackModel,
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
    if (spec.signal?.aborted) {
      return err({
        kind: "aborted",
        message: "claude CLI call aborted",
        usage: { inputTokens: 0, outputTokens: 0, costUsd: 0, durationMs: 0 },
      });
    }
    let memory: string;
    try {
      memory = await readProjectMemory(spec.cwd, spec.memoryRef);
    } catch (cause) {
      const usage = { inputTokens: 0, outputTokens: 0, costUsd: 0, durationMs: 0 };
      return err({ kind: "execution", message: String(cause), usage });
    }
    const prompt = spec.data ? `${spec.prompt}\n\n${wrapUntrusted(spec.data)}` : spec.prompt;
    const allowed = scopeAllowedTools(spec.allowedTools);
    const disallowed = [
      ...AGENT_DENIED_TOOLS,
      ...(spec.allowedTools.length === 0 ? ["Edit", "Write", "NotebookEdit"] : []),
    ];
    return this.invoke({
      prompt,
      memory,
      cwd: spec.cwd,
      model: spec.model,
      fallbackModel: spec.fallbackModel,
      effort: spec.effort,
      maxTurns: spec.maxTurns,
      maxBudgetUsd: spec.maxBudgetUsd,
      resumeSessionId: spec.resumeSessionId,
      allowedTools: allowed,
      disallowedTools: disallowed,
      timeoutMs: spec.timeoutMs,
      signal: spec.signal,
    });
  }

  private buildArgv(req: CliInvokeReq): string[] {
    const argv = [
      "claude",
      "--print",
      // One line per message, so that a call that is stopped has already said what it used.
      "--output-format=stream-json",
      "--verbose",
      "--permission-mode",
      "dontAsk",
      "--setting-sources",
      "user",
      "--strict-mcp-config",
      `--settings=${this.settingsFor(req.allowedTools)}`,
    ];
    if (req.resumeSessionId && SAFE_SESSION_ID_RE.test(req.resumeSessionId)) {
      argv.push("--resume", req.resumeSessionId);
    }
    if (req.memory) argv.push(`--append-system-prompt=${req.memory}`);
    if (req.model) argv.push("--model", req.model);
    if (req.fallbackModel) argv.push("--fallback-model", req.fallbackModel);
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

  private async run(req: CliInvokeReq): Promise<ProcessResult> {
    const argv = this.buildArgv(req);
    const timeoutMs = req.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const at = req.cwd ? { cwd: req.cwd } : {};
    const abort = req.signal ? { abort: req.signal } : {};
    const env = req.allowedTools.includes("Bash")
      ? { ...this.env, ...(await gitIdentityEnv(this.runner, this.env, req.cwd)) }
      : this.env;
    if (!this.opts.srt) {
      return withOwnTempFolder((folder) => {
        const own = { ...env, CLAUDE_CODE_TMPDIR: folder };
        return runOrFail(this.runner, { argv, ...at, ...abort, env: own, timeoutMs });
      });
    }
    const { dispose, ...boxed } = wrapInSrt(argv, env, req.cwd);
    try {
      return await runOrFail(this.runner, { ...boxed, ...at, ...abort, timeoutMs });
    } finally {
      dispose();
    }
  }

  private parseOutcome(out: ProcessResult, durationMs: number): Result<TaskOutcome, AgentFailure> {
    const extracted = extractClaudeOutput(out.stdout);
    const record = extracted.record as SDKResultMessage | undefined;
    if (out.timedOut || (!record && isMessageStream(out.stdout))) return err(unfinished(out));
    const { input, output } = record?.modelUsage
      ? tokensOf(record)
      : { input: extracted.inputTokens, output: extracted.outputTokens };
    const usage = {
      inputTokens: input,
      outputTokens: output,
      costUsd: extracted.costUsd,
      durationMs,
      ...meterStream(out.stdout).context(record?.modelUsage),
    };
    const sessionId = extracted.sessionId ?? "";
    if (record?.subtype && !isCleanSuccess(record)) {
      return err(failure({ result: record }, usage, false, false));
    }
    if (out.exitCode !== 0) {
      const said = out.stdout.trim() ? extracted.text : out.stderr.trim();
      const message = said || `claude exited with ${out.exitCode}`;
      return err({
        kind: classifyText(message),
        message,
        usage,
        ...(sessionId ? { sessionId } : {}),
      });
    }
    const more = extracted.denied?.length ? { denied: extracted.denied } : {};
    return ok({ summary: extracted.text, usage, turns: 1, sessionId, ...more });
  }

  private async invoke(req: CliInvokeReq): Promise<Result<TaskOutcome, AgentFailure>> {
    const startedAt = Date.now();
    const out = await this.run(req);
    this.opts.keep?.(out.stdout);
    const durationMs = Math.max(0, Date.now() - startedAt);
    if (req.signal?.aborted) {
      const usage = { ...meterStream(out.stdout).spent(), durationMs };
      return err({ kind: "aborted", message: "claude CLI call aborted", usage });
    }
    return this.parseOutcome(out, durationMs);
  }
}
