import type { AdapterError } from "../../../../shared/kernel/ports";
import type { Result } from "../../../../shared/kernel/result";
import type { BenchArm, BenchRow, BenchTask, PlannedRun } from "../../domain/bench";
import {
  auditCommands,
  auditPatch,
  flagLine,
  isVoid,
  mayStart,
  pendingRuns,
  planRuns,
  spentUsd,
  topFlags,
} from "../../domain/bench";
import type { ArmOutcome, BenchPorts } from "../../ports";

export interface RunRequest {
  readonly tasks: readonly BenchTask[];
  readonly arms: readonly BenchArm[];
  readonly trials: number;
  readonly budgetUsd: number;
}

export interface RunSummary {
  readonly ran: number;
  readonly skipped: number;
  readonly stoppedForBudget: boolean;
  readonly spentUsd: number;
}

type Progress = (row: BenchRow, index: number, total: number) => void;

async function grade(task: BenchTask, patch: string, out: ArmOutcome, ports: BenchPorts) {
  if (out.status !== "ok") return { resolved: false, note: out.note };
  if (task.suite === "swe-bench-verified")
    return { resolved: null, note: "awaiting swebench harness" };
  const clean = await ports.workspaces.prepare(task, "grade", patch);
  if (!clean.ok) return { resolved: false, note: `grading failed: ${clean.error.message}` };
  try {
    const g = await ports.grader.grade(task, clean.value);
    if (!g.ok) return { resolved: false, note: `grading failed: ${g.error.message}` };
    return { resolved: g.value.resolved, note: g.value.detail };
  } finally {
    await ports.workspaces.dispose(clean.value);
  }
}

/** Grades what was captured. A patch that could not be captured has no result, not a failed one. */
async function gradeCaptured(
  task: BenchTask,
  diff: Result<string, AdapterError>,
  out: ArmOutcome,
  ports: BenchPorts,
) {
  if (!diff.ok) return { resolved: null, note: `patch capture failed: ${diff.error.message}` };
  const empty = diff.value.trim() === "" && out.status === "ok";
  return empty
    ? { resolved: false, note: "empty patch" }
    : await grade(task, diff.value, out, ports);
}

type RowBase = Pick<BenchRow, "taskId" | "armId" | "trial" | "at">;

/** Integrity flags for a finished run: what the agent ran, and what its patch touches. */
function audit(task: BenchTask, out: ArmOutcome, patch: string, ports: BenchPorts) {
  const ctx = { guardedPaths: ports.workspaces.guardedPaths() };
  return topFlags([...auditCommands(out.commands ?? [], task, ctx), ...auditPatch(patch, task)]);
}

/** Saves the captured patch, audits the run, and grades the saved patch in a fresh workspace. */
async function finishRun(
  base: RowBase,
  task: BenchTask,
  arm: BenchArm,
  out: ArmOutcome,
  diff: Result<string, AdapterError>,
  ports: BenchPorts,
) {
  const patch = diff.ok ? diff.value : "";
  await ports.store.savePatch(arm.id, task.id, base.trial, patch);
  if (out.trajectory) await ports.store.saveTrajectory(arm.id, task.id, base.trial, out.trajectory);
  const flags = audit(task, out, patch, ports);
  const voided = isVoid(flags);
  const g = await gradeCaptured(task, diff, out, ports);
  const row: BenchRow = {
    ...base,
    status: diff.ok ? out.status : "error",
    resolved: voided ? false : g.resolved,
    costUsd: out.costUsd,
    durationMs: out.durationMs,
    patchBytes: patch.length,
    note: voided ? `voided by integrity check; ${g.note}` : g.note,
    flags: flags.map(flagLine),
  };
  return row;
}

/** Prepares a workspace, runs the arm, disposes the workspace, then grades the saved patch clean. */
async function runOne(p: PlannedRun, task: BenchTask, arm: BenchArm, ports: BenchPorts) {
  const base = { taskId: p.taskId, armId: p.armId, trial: p.trial, at: "" };
  const dir = await ports.workspaces.prepare(task, `${arm.id}-${p.trial}`);
  const stamp = (row: BenchRow): BenchRow => ({ ...row, at: new Date(ports.now()).toISOString() });
  if (!dir.ok) {
    const note = `workspace: ${dir.error.message}`;
    const failed: BenchRow = {
      ...base,
      status: "harness_error",
      resolved: null,
      costUsd: null,
      durationMs: 0,
      patchBytes: 0,
      note,
    };
    return stamp(failed);
  }
  let out: ArmOutcome;
  let diff: Result<string, AdapterError>;
  try {
    out = await ports.arms.run(arm, task, dir.value);
    diff = await ports.workspaces.diff(dir.value, task.baseCommit);
  } finally {
    await ports.workspaces.dispose(dir.value);
  }
  return stamp(await finishRun(base, task, arm, out, diff, ports));
}

/**
 * Runs every pending (task, arm, trial) in a paired order, appending one row per run, and stops
 * before any run the budget cannot cover. Resumable: rows already in the store are skipped.
 */
export async function runBenchmark(req: RunRequest, ports: BenchPorts, onRow: Progress = () => {}) {
  const existing = await ports.store.rows();
  if (!existing.ok) return existing;
  const rows = [...existing.value];
  const plan = planRuns(req.tasks, req.arms, req.trials);
  const todo = pendingRuns(plan, rows);
  const tasks = new Map(req.tasks.map((t) => [t.id, t]));
  const arms = new Map(req.arms.map((a) => [a.id, a]));
  let ran = 0;
  for (const p of todo) {
    const task = tasks.get(p.taskId);
    const arm = arms.get(p.armId);
    if (!task || !arm) continue;
    if (!mayStart(spentUsd(rows, req.arms), arm.estimateUsd, req.budgetUsd)) {
      return {
        ok: true,
        value: summary(ran, plan.length - todo.length, true, rows, req.arms),
      } as const;
    }
    const row = await runOne(p, task, arm, ports);
    const saved = await ports.store.append(row);
    if (!saved.ok) return saved;
    rows.push(row);
    onRow(row, ++ran, todo.length);
  }
  return {
    ok: true,
    value: summary(ran, plan.length - todo.length, false, rows, req.arms),
  } as const;
}

function summary(
  ran: number,
  skipped: number,
  stopped: boolean,
  rows: BenchRow[],
  arms: readonly BenchArm[],
): RunSummary {
  return { ran, skipped, stoppedForBudget: stopped, spentUsd: spentUsd(rows, arms) };
}
