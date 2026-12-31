/**
 * `shipwright loop --worktree` and `--agents N`: the work happens in a copy of the folder, and lands
 * in the folder as one judged patch (ADR-0011) once the loop has accepted it (ADR-0075).
 */

import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import { newRunId } from "../../../shared/kernel/run-id";
import type { LoopOptions } from "../domain/loop-args";
import type { LoopPorts } from "../loop-ports";
import type { PatchHandoffPort } from "../patch-handoff-port";
import type {
  DecomposedTaskSpec,
  PipelineBuildLoopRequest,
  PipelineLoopRunner,
} from "../pipeline-ports";
import { type LoopResult, runLoop } from "./loop";
import { resolveDod, resolveGoal } from "./loop-session";
import { buildParts } from "./subtask-build";

export interface GoalToCut {
  readonly goal: string;
  readonly agents: number;
  readonly roles: readonly string[];
  readonly folder: string;
}

/** The parts of a goal; fewer than two when it is better built in one piece. */
export interface GoalParts {
  readonly parts: readonly DecomposedTaskSpec[];
  readonly reasoning: string;
  readonly costUsd: number;
}

export interface LoopCopyPorts {
  readonly loop: LoopPorts;
  readonly handoff: PatchHandoffPort;
  readonly loopRunner: PipelineLoopRunner;
  cutGoal(goal: GoalToCut): Promise<Result<GoalParts, string>>;
}

interface Copy {
  readonly opts: LoopOptions;
  readonly ports: LoopCopyPorts;
  /** The person's folder and the commit that the copy starts from. */
  readonly folder: string;
  readonly baseSha: string;
  readonly dir: string;
  emit(line: string): void;
}

/** The goal that the last loop works on, and what it cost to get there. */
interface Prepared {
  readonly goal: string;
  readonly costUsd: number;
}

const failed = (message: string) => err<AdapterError>({ kind: "failed", message });

const unsaved = (status: string): readonly string[] =>
  status.split("\n").filter((line) => line.trim() && !line.startsWith("??"));

/** Finds the folder and its commit. Work that is not committed would be missing in the copy. */
async function startOf(
  opts: LoopOptions,
  { git, cwd }: LoopPorts,
): Promise<Result<{ readonly folder: string; readonly baseSha: string }, AdapterError>> {
  const root = await git.repoRoot(opts.repoOverride ?? cwd());
  if (!root.ok) return root;
  const head = await git.headSha(root.value);
  if (!head.ok) return head;
  if (unsaved(await git.statusShort(root.value)).length > 0) {
    return failed("Commit or stash your changes first: the copy starts from the last commit");
  }
  return ok({ folder: root.value, baseSha: head.value });
}

const partRequest = (
  opts: LoopOptions,
  repoDir: string,
  goal: string,
  maxCostUsd: number,
): PipelineBuildLoopRequest => ({
  repoDir,
  goal,
  testCmd: opts.testCmd,
  ...(opts.fastTestCmd ? { fastTestCmd: opts.fastTestCmd } : {}),
  maxIterations: opts.maxIterations,
  ...(opts.maxTurns ? { maxTurns: opts.maxTurns } : {}),
  model: opts.model,
  fallbackModel: opts.fallbackModel,
  ...(opts.effort ? { effort: opts.effort } : {}),
  local: true,
  ...(maxCostUsd > 0 ? { maxCostUsd } : {}),
  issueNumber: opts.costIssue,
});

/** Lets several agents build the parts of the goal, and brings what they made to the copy. */
async function buildWithAgents(copy: Copy, goal: string): Promise<Result<Prepared, AdapterError>> {
  const { opts, ports, dir, emit } = copy;
  emit(`▸ Cutting the goal into parts for ${opts.agents} agents`);
  const cut = await ports.cutGoal({ goal, agents: opts.agents, roles: opts.roles, folder: dir });
  if (!cut.ok) {
    emit(`  ⚠ No usable parts (${cut.error}), so one agent builds it`);
    return ok({ goal, costUsd: 0 });
  }
  const { parts, reasoning, costUsd } = cut.value;
  emit(`  ${reasoning}`);
  if (parts.length < 2) {
    emit("  One agent builds it");
    return ok({ goal, costUsd });
  }
  for (const { id, title } of parts) emit(`  ${id}: ${title}`);
  // One share of the budget stays for the loop that follows.
  const share = (opts.maxCostUsd - costUsd) / (parts.length + 1);
  const { now } = ports.loop;
  const built = await buildParts(
    {
      id: newRunId("loop", now()),
      goal,
      repoRoot: dir,
      baseSha: copy.baseSha,
      lockedTests: opts.lockedTests,
      workers: opts.agents,
      handoff: ports.handoff,
      loopRunner: ports.loopRunner,
      request: (repoDir, part) => partRequest(opts, repoDir, part, share),
      diff: (at, base) => ports.loop.git.diffText(at, base),
      now,
      emit,
    },
    parts,
  );
  if (!built) return ok({ goal, costUsd });
  const { refused, totalCostUsd } = built.report;
  if (refused) return failed(refused.message);
  return ok({ goal: built.goal, costUsd: costUsd + totalCostUsd });
}

/** Brings the accepted work to the person's folder, also when that has a new commit by now. */
async function land(copy: Copy, goal: string): Promise<Result<void, AdapterError>> {
  const { ports, folder, baseSha, dir, emit } = copy;
  const { handoff } = ports;
  const head = await ports.loop.git.headSha(folder);
  if (!head.ok) return head;
  const moved = head.value !== baseSha;
  const from = moved ? await handoff.carryOver(folder, baseSha, dir, head.value) : ok(dir);
  if (!from.ok) return from;
  try {
    const title = goal.split("\n")[0]?.slice(0, 72) ?? "";
    const done = await handoff.exportAndApply(folder, head.value, from.value, `feat: ${title}`);
    if (!done.ok) return done;
    const sha = done.value.sha?.slice(0, 8);
    emit(done.value.applied ? `✓ Landed in ${folder} as ${sha}` : "✓ There was nothing to change");
    return ok(undefined);
  } finally {
    if (moved) await handoff.cleanup(from.value);
  }
}

async function workIn(copy: Copy, goal: string): Promise<Result<LoopResult, AdapterError>> {
  const { opts, ports, dir, emit } = copy;
  const prepared: Result<Prepared, AdapterError> =
    opts.agents > 1 ? await buildWithAgents(copy, goal) : ok({ goal, costUsd: 0 });
  if (!prepared.ok) return prepared;
  const { costUsd } = prepared.value;
  const left = opts.maxCostUsd - costUsd;
  if (opts.maxCostUsd > 0 && left <= 0) return failed(`The parts used up the $${opts.maxCostUsd}`);
  const { goalFile: _, ...rest } = opts;
  const own: LoopOptions = {
    ...rest,
    goal: prepared.value.goal,
    repoOverride: dir,
    maxCostUsd: opts.maxCostUsd > 0 ? left : 0,
  };
  const res = await runLoop(own, ports.loop, emit);
  if (!res.ok) return res;
  const result = { ...res.value, costUsd: res.value.costUsd + costUsd };
  if (result.exitCode !== 0) return ok(result);
  const landed = await land(copy, goal);
  return landed.ok
    ? ok(result)
    : failed(`The work passed but did not land: ${landed.error.message}`);
}

/** Runs the loop in a copy of the folder. The copy stays when its work did not get to the folder. */
export async function runLoopInCopy(
  opts: LoopOptions,
  ports: LoopCopyPorts,
  emit: (line: string) => void,
): Promise<Result<LoopResult, AdapterError>> {
  // Asked here too: the parts are cut and built, at a cost, before the last loop reads the file.
  const dod = await resolveDod(opts, ports.loop);
  if (!dod.ok) return dod;
  const [goal, start] = [await resolveGoal(opts, ports.loop), await startOf(opts, ports.loop)];
  if (!goal.ok) return goal;
  if (!start.ok) return start;
  const { folder, baseSha } = start.value;
  const made = await ports.handoff.prepare(folder, baseSha);
  if (!made.ok) return made;
  const dir = made.value;
  await ports.handoff.linkDependencies?.(folder, dir);
  emit(`✓ Working in a copy, so your folder stays as it is: ${dir}`);
  const res = await workIn({ opts, ports, folder, baseSha, dir, emit }, goal.value);
  if (res.ok && res.value.exitCode === 0) await ports.handoff.cleanup(dir);
  else emit(`  The copy stays: ${dir}`);
  return res;
}
