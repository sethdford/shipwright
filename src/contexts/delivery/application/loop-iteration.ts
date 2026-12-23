import type { FenceToken } from "../../../shared/kernel/durability";
import type { AdapterError, AgentFailureKind, AgentUsage } from "../../../shared/kernel/ports";
import { ok, type Result } from "../../../shared/kernel/result";
import type { LoopOptions } from "../domain/loop-args";
import { hasCompletionSignal, type LoopRunState } from "../domain/loop-convergence";
import {
  buildLoopPrompt,
  detectSecretLeak,
  evaluateDeletionBlastRadius,
  evaluateTestGateDiff,
  type TestGateDiffVerdict,
} from "../domain/loop-state";
import { stoppedAtLimit } from "../domain/stage-usage";
import type { LoopPorts } from "../loop-ports";
import { BUILDER_TOOLS } from "./prompts";

// 30 min, as in the pipeline's test stage: a 2 min cap failed every iteration of a repo whose
// suite takes longer, and the loop read that as a stuck build (#9060).
const TEST_TIMEOUT_MS = 1_800_000;
const AGENT_TIMEOUT_MS = 1_800_000;
const PASS_VERDICT: TestGateDiffVerdict = {
  passed: true,
  preexisting: false,
  newFailures: [],
  oldFailures: [],
  verdict: "pass",
};

export interface TestGateOutcome {
  readonly passed: boolean;
  readonly output: string;
  readonly verdict: TestGateDiffVerdict;
  readonly evidenceJson: string;
}

function selectPrimaryTestCmd(opts: LoopOptions, iteration: number): string {
  if (!opts.fastTestCmd) return opts.testCmd;
  if (iteration % opts.fastTestInterval === 0 || iteration === opts.maxIterations) {
    return opts.testCmd || opts.fastTestCmd;
  }
  return opts.fastTestCmd;
}

async function runSingleTestCmd(
  ports: LoopPorts,
  repoRoot: string,
  cmd: string,
  baseSha: string,
  lockedTests: readonly string[],
): Promise<{
  readonly outcome: TestGateDiffVerdict;
  readonly output: string;
  readonly cmd: string;
}> {
  const res = await ports.commands.run(cmd, repoRoot, TEST_TIMEOUT_MS);
  const passed = res.ok && res.value.passed;
  const output = res.ok ? res.value.tail : res.error.message;
  if (passed) return { cmd, output, outcome: PASS_VERDICT };
  const hasBase = Boolean(baseSha);
  const baseOutput =
    hasBase && ports.git.runBaseTests ? await ports.git.runBaseTests(repoRoot, baseSha, cmd) : null;
  const timedOut = !res.ok || res.value.timedOut;
  const all = res.ok ? (res.value.output ?? output) : output;
  const outcome = evaluateTestGateDiff(
    false,
    timedOut ? "" : all,
    baseOutput,
    hasBase,
    lockedTests,
  );
  return { cmd, output, outcome };
}

function tagFor(verdict: TestGateDiffVerdict) {
  if (verdict.preexisting) return "[PRE-EXISTING]";
  if (verdict.verdict === "new-failures")
    return `[NEW FAILURES: ${verdict.newFailures.join(", ")}]`;
  return "";
}

function formatGateLine(verdict: TestGateDiffVerdict, output: string): string {
  const tag = tagFor(verdict);
  return `${tag} ${output}`.trim();
}

/** Runs primary + additional test commands and records structured test evidence. */
export async function runLoopTestGate(
  opts: LoopOptions,
  state: LoopRunState,
  repoRoot: string,
  ports: LoopPorts,
): Promise<TestGateOutcome> {
  const cmds = [selectPrimaryTestCmd(opts, state.iteration), ...opts.additionalTestCmds].filter(
    Boolean,
  );
  if (cmds.length === 0) {
    return { passed: true, output: "", verdict: PASS_VERDICT, evidenceJson: "[]" };
  }
  const evidence: Record<string, unknown>[] = [];
  const outputs: string[] = [];
  let allPassed = true;
  let lastVerdict: TestGateDiffVerdict = PASS_VERDICT;
  for (const cmd of cmds) {
    const r = await runSingleTestCmd(ports, repoRoot, cmd, state.loopStartCommit, opts.lockedTests);
    lastVerdict = r.outcome;
    if (!r.outcome.passed) allPassed = false;
    outputs.push(formatGateLine(r.outcome, r.output));
    evidence.push({
      cmd: r.cmd,
      passed: r.outcome.passed,
      preexisting: r.outcome.preexisting,
      new_failures: r.outcome.newFailures,
      verdict: r.outcome.verdict,
    });
  }
  const evidenceJson = JSON.stringify(evidence);
  await ports.artifacts.write(
    `${repoRoot}/.claude/loop-logs/test-evidence-iter-${state.iteration}.json`,
    evidenceJson,
  );
  return { passed: allPassed, output: outputs.join("\n"), verdict: lastVerdict, evidenceJson };
}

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

interface IterationArtifacts {
  readonly ports: LoopPorts;
  readonly repoRoot: string;
  readonly fence: FenceToken;
  readonly iterNum: number;
  readonly exitCode: number;
  readonly usage: AgentUsage;
  readonly outputText: string;
  readonly promptLen: number;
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
  return secretLeaks;
}

export interface LoopIterationInput {
  readonly testFeedback: string;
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

/** The tool calls the policy refused, so a run shows what stopped its agent (#4566). */
export function deniedLines(denied: readonly string[] = []): readonly string[] {
  if (denied.length === 0) return [];
  const shown = denied.slice(0, 5).map((d) => `    ${d}`);
  return [`  Refused by the agent policy: ${denied.length} call(s)`, ...shown];
}
