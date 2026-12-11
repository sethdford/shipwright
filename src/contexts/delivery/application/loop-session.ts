import type { FenceToken } from "../../../shared/kernel/durability";
import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { LoopOptions } from "../domain/loop-args";
import type { LoopRunState } from "../domain/loop-convergence";
import { parseLoopStateMarkdown } from "../domain/loop-state";
import type { LoopPorts } from "../loop-ports";

export const LOOP_LEASE_MS = 300_000;

async function resolveGoal(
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

export async function acquireLoopLease(
  ports: LoopPorts,
  runId: string,
): Promise<Result<FenceToken, AdapterError>> {
  const pool = `loop:${runId}`;
  const enq = await ports.durability.queue.enqueue({
    pool,
    runId,
    dedupeKey: `${pool}:attempt:${ports.now()}`,
    payload: { kind: "loop", runId },
  });
  if (!enq.ok && enq.error.kind !== "duplicate") {
    return err({ kind: "failed", message: enq.error.message });
  }
  const claimed = await ports.durability.queue.claim(pool, `loop-worker:${runId}`, LOOP_LEASE_MS);
  if (!claimed.ok) return err({ kind: "failed", message: claimed.error.message });
  if (!claimed.value) return err({ kind: "transient", message: `loop lease held for ${runId}` });
  return ok(claimed.value.fence);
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
  const [headRes, resumed, dodRes] = await Promise.all([
    ports.git.headSha(repoRoot),
    loadResumedState(repoRoot, opts, ports),
    opts.dodFile ? ports.files.readText(opts.dodFile) : Promise.resolve(null),
  ]);
  const goal = goalRes.value || resumed.goal || "";
  if (!goal) return err({ kind: "failed", message: "Missing goal (and no state to resume)" });
  const runId = resumed.runId ?? `loop-${ports.now()}`;
  const initial = initialLoopState(runId, goal, opts, resumed, headRes.ok ? headRes.value : "");
  return ok({ repoRoot, initial, dod: dodRes?.ok ? dodRes.value : "" });
}
