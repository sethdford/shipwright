import type { FenceToken } from "../../../shared/kernel/durability";
import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import { newRunId } from "../../../shared/kernel/run-id";
import { claimWork } from "../../../shared/kernel/work-lease";
import type { LoopOptions } from "../domain/loop-args";
import type { LoopRunState } from "../domain/loop-convergence";
import { parseLoopStateMarkdown } from "../domain/loop-state";
import type { LoopPorts } from "../loop-ports";

export const LOOP_LEASE_MS = 300_000;

export async function resolveGoal(
  opts: LoopOptions,
  ports: LoopPorts,
): Promise<Result<string, AdapterError>> {
  if (!opts.goalFile) return ok(opts.goal);
  const read = await ports.files.readText(opts.goalFile);
  if (!read.ok) {
    return err({ kind: "failed", message: `--goal-file needs a readable file: ${opts.goalFile}` });
  }
  const text = read.value.trim();
  return text
    ? ok(text)
    : err({ kind: "failed", message: `--goal-file is empty: ${opts.goalFile}` });
}

/** The checklist of `--definition-of-done`. A run never goes on without one that was named. */
export async function resolveDod(
  opts: LoopOptions,
  ports: LoopPorts,
): Promise<Result<string, AdapterError>> {
  if (!opts.dodFile) return ok("");
  const read = await ports.files.readText(opts.dodFile);
  if (read.ok) return read;
  const message = `--definition-of-done needs a readable file: ${opts.dodFile}`;
  return err({ kind: "failed", message });
}

async function loadResumedState(
  repoRoot: string,
  opts: LoopOptions,
  ports: LoopPorts,
): Promise<Partial<LoopRunState>> {
  if (!opts.resume) return {};
  const md = await ports.artifacts.read(`${repoRoot}/.claude/loop-state.md`);
  if (!md.ok) return {};
  const p = parseLoopStateMarkdown(md.value);
  return {
    ...(p.runId ? { runId: p.runId } : {}),
    ...(p.goal ? { goal: p.goal } : {}),
    ...(p.iteration !== undefined ? { iteration: p.iteration } : {}),
    ...(p.consecutiveFailures !== undefined ? { consecutiveFailures: p.consecutiveFailures } : {}),
    ...(p.totalCommits !== undefined ? { totalCommits: p.totalCommits } : {}),
    ...(p.loopStartCommit ? { loopStartCommit: p.loopStartCommit } : {}),
  };
}

function initialLoopState(
  runId: string,
  goal: string,
  opts: LoopOptions,
  resumed: Partial<LoopRunState>,
  headSha: string,
): LoopRunState {
  return {
    runId,
    goal,
    iteration: resumed.iteration ?? 0,
    maxIterations: opts.maxIterations,
    extensionCount: 0,
    maxExtensions: opts.maxExtensions,
    extensionSize: opts.extensionSize,
    autoExtend: opts.autoExtend,
    consecutiveFailures: resumed.consecutiveFailures ?? 0,
    circuitBreakerThreshold: opts.circuitBreakerThreshold,
    minProgressLines: opts.minProgressLines,
    totalCommits: resumed.totalCommits ?? 0,
    velocityHistory: [],
    stucknessCount: 0,
    status: "running",
    loopStartCommit: resumed.loopStartCommit ?? headSha,
    testPassed: true,
    qualityGatePassed: true,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
  };
}

export function acquireLoopLease(
  ports: LoopPorts,
  runId: string,
): Promise<Result<FenceToken, AdapterError>> {
  const pool = `loop:${runId}`;
  return claimWork(ports.durability.queue, {
    pool,
    runId,
    dedupeKey: `${pool}:attempt:${ports.now()}`,
    workerId: `loop-worker:${runId}`,
    leaseMs: LOOP_LEASE_MS,
    payload: { kind: "loop", runId },
    held: `loop lease held for ${runId}`,
  });
}

export async function prepareLoopRun(
  opts: LoopOptions,
  ports: LoopPorts,
): Promise<
  Result<
    { readonly repoRoot: string; readonly initial: LoopRunState; readonly dod: string },
    AdapterError
  >
> {
  const goalRes = await resolveGoal(opts, ports);
  if (!goalRes.ok) return goalRes;
  const dodRes = await resolveDod(opts, ports);
  if (!dodRes.ok) return dodRes;
  const targetDir = opts.repoOverride ?? ports.cwd();
  if (!(await ports.git.isGitRepo(targetDir))) {
    return err({ kind: "failed", message: `Not inside a git repository: ${targetDir}` });
  }
  if (!(await ports.checkClaudeAvailable())) {
    return err({ kind: "not_found", message: "Claude Code CLI not found on PATH" });
  }
  const rootRes = await ports.git.repoRoot(targetDir);
  if (!rootRes.ok) return rootRes;
  const repoRoot = rootRes.value;
  const [headRes, resumed] = await Promise.all([
    ports.git.headSha(repoRoot),
    loadResumedState(repoRoot, opts, ports),
  ]);
  const goal = goalRes.value || resumed.goal || "";
  if (!goal) return err({ kind: "failed", message: "Missing goal (and no state to resume)" });
  // Subtasks built side by side can start their loops in the same millisecond.
  const runId = resumed.runId ?? newRunId("loop", ports.now());
  const initial = initialLoopState(runId, goal, opts, resumed, headRes.ok ? headRes.value : "");
  return ok({ repoRoot, initial, dod: dodRes.value });
}
