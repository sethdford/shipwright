import type { FenceToken } from "../../../shared/kernel/durability";
import type { AdapterError, AgentFailureKind, AgentUsage } from "../../../shared/kernel/ports";
import { ok, type Result } from "../../../shared/kernel/result";
import type { LoopOptions } from "../domain/loop-args";
import type { LoopRunState } from "../domain/loop-convergence";
import { hasCompletionSignal } from "../domain/loop-markers";
import {
  buildLoopPrompt,
  detectSecretLeak,
  evaluateDeletionBlastRadius,
} from "../domain/loop-state";
import { stoppedAtLimit } from "../domain/stage-usage";
import type { LoopPorts } from "../loop-ports";
import { BUILDER_TOOLS } from "./prompts";

const AGENT_TIMEOUT_MS = 1_800_000;

export interface IterationResult {
  readonly outputText: string;
  readonly exitCode: number;
  readonly usage: AgentUsage;
  readonly completedSignal: boolean;
  readonly secretLeaks: readonly string[];
  readonly sessionId?: string;
  readonly denied?: readonly string[];
  readonly agentFailure?: AgentFailureKind;
}

async function journalIteration(
  ports: LoopPorts,
  fence: FenceToken,
  iterNum: number,
  exitCode: number,
  usage: AgentUsage,
  outputText: string,
  rawPromptChars: number,
): Promise<void> {
  await ports.durability.journal.append(fence, {
    type: "loop.iteration",
    at: new Date(ports.now()).toISOString(),
    data: {
      iteration: iterNum,
      exitCode,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      costUsd: usage.costUsd,
      completedSignal: hasCompletionSignal(outputText),
      rawPromptChars,
    },
  });
}

/** How full the context got and what was left out; nothing when the model did not say. */
async function journalContextUse(a: IterationArtifacts): Promise<void> {
  const { contextPct, cachedTokens = 0, inputTokens } = a.usage;
  if (contextPct === undefined) return;
  const raw = a.promptLen + a.cutChars;
  await a.ports.durability.journal.append(a.fence, {
    type: "loop.context_efficiency",
    at: new Date(a.ports.now()).toISOString(),
    data: {
      iteration: a.iterNum,
      budget_utilization: contextPct,
      raw_prompt_chars: raw,
      trimmed_prompt_chars: a.promptLen,
      trim_ratio: Math.round((a.cutChars / raw) * 1000) / 10,
      context_input_tokens: inputTokens,
      cached_tokens: cachedTokens,
    },
  });
}

interface IterationArtifacts {
  readonly ports: LoopPorts;
  readonly repoRoot: string;
  readonly fence: FenceToken;
  readonly iterNum: number;
  readonly exitCode: number;
  readonly usage: AgentUsage;
  readonly outputText: string;
  readonly promptLen: number;
  readonly cutChars: number;
  readonly goal: string;
  /** The loop's start commit; secrets in committed work are scanned too. */
  readonly base?: string;
}

async function recordIterationArtifacts(a: IterationArtifacts): Promise<readonly string[]> {
  await a.ports.artifacts.write(
    `${a.repoRoot}/.claude/loop-logs/iteration-${a.iterNum}.log`,
    a.outputText,
  );
  const diffText = await a.ports.git.diffText(a.repoRoot, a.base);
  const secretLeaks = [...detectSecretLeak(diffText)];
  const blast = evaluateDeletionBlastRadius(diffText, a.goal);
  if (blast.blocked && blast.reason) secretLeaks.push(blast.reason);
  await journalIteration(
    a.ports,
    a.fence,
    a.iterNum,
    a.exitCode,
    a.usage,
    a.outputText,
    a.promptLen,
  );
  await journalContextUse(a);
  return secretLeaks;
}

export interface LoopIterationInput {
  readonly testFeedback: string;
  /** How much of the test output was cut before it became `testFeedback`. */
  readonly cutChars?: number;
  readonly stucknessHint: string;
  readonly dod: string;
  readonly batsBlock?: string;
  readonly explorerPacket?: string;
  readonly foldedMemory?: string;
  readonly resumeSessionId?: string;
  readonly maxTurns?: number;
  readonly maxBudgetUsd?: number;
  readonly effort?: import("../../../shared/kernel/ports").Effort;
}

async function invokeLoopAgent(
  opts: LoopOptions,
  state: LoopRunState,
  repoRoot: string,
  prompt: string,
  input: LoopIterationInput,
  ports: LoopPorts,
): Promise<Omit<IterationResult, "completedSignal" | "secretLeaks">> {
  const task = await ports.agent.runTask({
    prompt,
    data: state.goal,
    cwd: repoRoot,
    model: opts.model,
    effort: input.effort ?? opts.effort ?? "high",
    allowedTools: BUILDER_TOOLS,
    maxTurns: input.maxTurns ?? opts.maxTurns ?? 30,
    maxBudgetUsd: input.maxBudgetUsd ?? 5,
    timeoutMs: AGENT_TIMEOUT_MS,
    ...(input.resumeSessionId ? { resumeSessionId: input.resumeSessionId } : {}),
  });
  const sessionId = task.ok ? task.value.sessionId : task.error.sessionId;
  return {
    outputText: task.ok ? task.value.summary : task.error.message,
    usage: task.ok ? task.value.usage : task.error.usage,
    exitCode: task.ok || stoppedAtLimit(task.error.kind) ? 0 : 1,
    ...(task.ok ? {} : { agentFailure: task.error.kind }),
    ...(sessionId ? { sessionId } : {}),
    ...(task.ok && task.value.denied ? { denied: task.value.denied } : {}),
  };
}

/** Executes one Claude agent iteration via `AgentRunner` and journals its output under `fence`. */
export async function executeLoopIteration(
  opts: LoopOptions,
  state: LoopRunState,
  repoRoot: string,
  fence: FenceToken,
  feedback: LoopIterationInput,
  ports: LoopPorts,
): Promise<Result<IterationResult, AdapterError>> {
  const [gitStatus, recentLog] = await Promise.all([
    ports.git.statusShort(repoRoot),
    ports.git.recentLog(repoRoot, 5),
  ]);
  const prompt = buildLoopPrompt(opts, state, {
    ...feedback,
    gitStatus,
    recentLog,
    dodContent: feedback.dod,
  });
  const res = await invokeLoopAgent(opts, state, repoRoot, prompt, feedback, ports);
  const secretLeaks = await recordIterationArtifacts({
    ports,
    repoRoot,
    fence,
    iterNum: state.iteration + 1,
    ...res,
    promptLen: prompt.length,
    cutChars: feedback.cutChars ?? 0,
    goal: state.goal,
    ...(state.loopStartCommit ? { base: state.loopStartCommit } : {}),
  });
  return ok({ ...res, completedSignal: hasCompletionSignal(res.outputText), secretLeaks });
}

// 300 cut off the reason: attrs and fd failed on "I can't make them pass because", and no more.
const AGENT_LINE_CHARS = 1_500;

/** One line on what the agent returned, so a failed build shows why (#9060: 3 silent iterations). */
export function agentLine(iter: {
  readonly exitCode: number;
  readonly outputText: string;
}): string {
  const text =
    iter.outputText.replace(/\s+/g, " ").trim().slice(0, AGENT_LINE_CHARS) || "(no output)";
  return `  Agent: ${iter.exitCode === 0 ? "ok" : "error"} — ${text}`;
}

/** Everything the agent said, for `--verbose`. Indented, so that no line passes for the loop's own. */
export const fullOutput = (iter: { readonly exitCode: number; readonly outputText: string }) =>
  `  Agent: ${iter.exitCode === 0 ? "ok" : "error"}\n${iter.outputText.replace(/^/gm, "    ")}`;

/** The tool calls the policy refused, so a run shows what stopped its agent (#4566). */
export function deniedLines(denied: readonly string[] = []): readonly string[] {
  if (denied.length === 0) return [];
  const shown = denied.slice(0, 5).map((d) => `    ${d}`);
  return [`  Refused by the agent policy: ${denied.length} call(s)`, ...shown];
}
