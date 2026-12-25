// Helper functions for process-tree run interventions invoked by dashboard/server.ts.

import type { IssueRef } from "./issue-ref.js";
import {
  pauseTrees,
  resumeLeftovers,
  resumeTrees,
  stopTrees,
  type TreeJob,
  type TreeSignalResult,
} from "./subprocess-guards.js";

export type RunAction = "pause" | "resume" | "abort";

/** "47m", "13h 8m": a duration in seconds as an operator reads it. */
export function durationText(seconds: number): string {
  const m = Math.round(seconds / 60);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

// Tests set a longer grace to prove a stop outlasts Bun's 10 s default idle timeout.
const STOP_GRACE_MS = Number(process.env.SW_DASHBOARD_STOP_GRACE_MS) || 5000;
const TREE_ACTIONS = {
  pause: pauseTrees,
  resume: resumeTrees,
  abort: (jobs: TreeJob[]) => stopTrees(jobs, STOP_GRACE_MS),
} as const;

export function treeJob(j: Record<string, unknown>): TreeJob {
  return { root: j.pid, startedAt: j.started_at, issue: j.issue };
}

/** A run counts as done only when something was signalled and nothing failed, was refused or escaped. */
export function treeOk(r: TreeSignalResult): boolean {
  return (
    !r.refused && !r.untraced && r.failed.length === 0 && r.signalled.length > 0
  );
}

/** Pause, resume or stop each run's whole process tree. Several stops share one grace period. */
export async function runActions(
  issues: IssueRef[],
  jobs: Array<Record<string, unknown> | null>,
  action: RunAction,
): Promise<TreeSignalResult[]> {
  const live = jobs.filter((j): j is Record<string, unknown> => j !== null);
  const done = await TREE_ACTIONS[action](live.map(treeJob));
  const gone = issues.filter((_, i) => !jobs[i]);
  const reaped =
    action === "resume"
      ? await resumeLeftovers(gone)
      : gone.map((): TreeSignalResult => ({
          pid: 0,
          signalled: [],
          failed: [],
          refused: "not running",
        }));
  return jobs.map(
    (j) => (j ? done.shift() : reaped.shift()) as TreeSignalResult,
  );
}

export async function runEmergencyBrake(
  daemonState: Record<string, unknown> | null,
): Promise<{
  paused: number;
  running: number;
  queued: number;
  jobs: Array<TreeSignalResult & { issue: IssueRef }>;
}> {
  const activeJobs =
    (daemonState?.active_jobs as Array<Record<string, unknown>>) || [];
  const queued = ((daemonState?.queued as Array<unknown>) || []).length;
  const trees = await pauseTrees(activeJobs.map(treeJob));
  const jobs = trees.map((r, i) => ({
    issue: activeJobs[i].issue as IssueRef,
    ...r,
  }));
  const paused = jobs.filter(
    (j) => !j.refused && j.failed.length === 0 && j.signalled.length > 0,
  ).length;
  return { paused, running: jobs.length, queued, jobs };
}

export async function runBulkIntervention(
  issues: IssueRef[],
  jobs: Array<Record<string, unknown> | null>,
  action: RunAction,
): Promise<Array<TreeSignalResult & { issue: IssueRef; ok: boolean }>> {
  const signalled = await runActions(issues, jobs, action);
  return signalled.map((r, i) => ({
    issue: issues[i],
    ok: treeOk(r),
    ...r,
  }));
}
