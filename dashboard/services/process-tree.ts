// Process-tree pause, resume, leftover continuation, and stop coordination.
// Snapshots are supplied by subprocess-guards.ts (the F12 allowlisted service).

import type { IssueRef } from "./issue-ref";
import { type ProcInfo, rootRefusal } from "./process-tree-matcher";
import {
  continueFrozen,
  isStopped,
  rememberFrozen,
  type Snapshot,
  Tree,
  type TreeJob,
  type TreeSignalResult,
} from "./process-tree-state";

export type { Snapshot, TreeJob, TreeSignalResult } from "./process-tree-state";

export async function resumeLeftoversWith(
  issues: IssueRef[],
  snap: Snapshot,
): Promise<TreeSignalResult[]> {
  const table = await snap();
  return issues.map((issue) => {
    const result: TreeSignalResult = {
      pid: 0,
      signalled: [],
      failed: [],
      refused: "not running",
    };
    continueFrozen(issue, result, table);
    return result;
  });
}

async function prepare(
  jobs: TreeJob[],
  snap: Snapshot,
): Promise<{ results: TreeSignalResult[]; trees: Tree[] }> {
  const table = await snap();
  const results: TreeSignalResult[] = [];
  const trees: Tree[] = [];
  for (const job of jobs) {
    const pid = typeof job.root === "number" ? job.root : 0;
    const refused = rootRefusal(job.root, job.startedAt, job.issue, table);
    if (refused) {
      results.push({ pid, signalled: [], failed: [], refused });
      continue;
    }
    const tree = new Tree(pid, table);
    trees.push(tree);
    results.push(tree.result);
  }
  return { results, trees };
}

async function freeze(
  trees: Tree[],
  snap: Snapshot,
  maxRounds = 10,
): Promise<void> {
  for (let round = 0; round < maxRounds; round++) {
    const table = await snap();
    let sent = false;
    for (const tree of trees) {
      for (const p of tree.live(table)) {
        if (
          (round === 0 || !isStopped(p)) &&
          tree.send(p, "SIGSTOP") &&
          !isStopped(p)
        )
          sent = true;
      }
    }
    if (!sent) break;
  }
}

async function thaw(trees: Tree[], snap: Snapshot): Promise<void> {
  const table = await snap().catch(() => null);
  for (const tree of trees) {
    for (const p of tree.stopped) {
      const now = table?.find((q) => q.pid === p.pid);
      if (!table || now?.startMs === p.startMs) tree.send(p, "SIGCONT", false);
    }
  }
}

async function reportUnstopped(trees: Tree[], snap: Snapshot): Promise<void> {
  const table = await snap();
  for (const tree of trees) {
    for (const p of tree.live(table)) {
      if (!isStopped(p))
        tree.result.failed.push({ pid: p.pid, error: "still running" });
    }
  }
}

export async function pauseTreesWith(
  jobs: TreeJob[],
  snap: Snapshot,
): Promise<TreeSignalResult[]> {
  const { results, trees } = await prepare(jobs, snap);
  try {
    await freeze(trees, snap);
    await reportUnstopped(trees, snap);
  } catch (err) {
    await thaw(trees, snap);
    throw err;
  }
  for (const tree of trees) tree.result.wasPaused = tree.stopped.length === 0;
  rememberFrozen(jobs, results, trees);
  return results;
}

export async function resumeTreesWith(
  jobs: TreeJob[],
  snap: Snapshot,
): Promise<TreeSignalResult[]> {
  const { results, trees } = await prepare(jobs, snap);
  const table = await snap();
  for (const tree of trees)
    for (const p of tree.live(table)) tree.send(p, "SIGCONT");
  const after = await snap();
  for (const tree of trees) {
    for (const p of tree.live(after)) {
      if (isStopped(p))
        tree.result.failed.push({ pid: p.pid, error: "still stopped" });
    }
  }
  results.forEach((r, i) => { continueFrozen(jobs[i].issue, r, after); });
  return results;
}

async function killSurvivors(trees: Tree[], snap: Snapshot): Promise<void> {
  await freeze(trees, snap);
  for (const tree of trees) tree.result.killed = [];
  let left: ProcInfo[][] = [];
  for (let i = 0; i < 10; i++) {
    const table = await snap();
    left = trees.map((tree) => tree.live(table));
    if (!left.some((l) => l.length)) break;
    trees.forEach((tree, t) => {
      for (const p of left[t]) {
        if (
          tree.send(p, "SIGKILL", false) &&
          !tree.result.killed?.includes(p.pid)
        ) {
          tree.result.killed?.push(p.pid);
        }
      }
    });
    await new Promise((r) => setTimeout(r, 200));
  }
  if (left.some((l) => l.length)) {
    const table = await snap();
    left = trees.map((tree) => tree.live(table));
  }
  trees.forEach((tree, i) => {
    for (const p of left[i])
      tree.result.failed.push({ pid: p.pid, error: "survived SIGKILL" });
  });
}

async function stopFrozen(
  trees: Tree[],
  graceMs: number,
  snap: Snapshot,
): Promise<void> {
  await freeze(trees, snap);
  const snapFrozen = await snap();
  for (const tree of trees) {
    for (const p of tree.live(snapFrozen)) {
      tree.send(p, "SIGTERM");
      tree.send(p, "SIGCONT", false);
    }
  }
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 150));
    const table = await snap();
    if (trees.every((tree) => tree.live(table).length === 0)) break;
  }
  await killSurvivors(trees, snap);
}

export async function stopTreesWith(
  jobs: TreeJob[],
  graceMs: number,
  snap: Snapshot,
): Promise<TreeSignalResult[]> {
  const { results, trees } = await prepare(jobs, snap);
  try {
    await stopFrozen(trees, graceMs, snap);
  } catch (err) {
    await thaw(trees, snap);
    throw err;
  }
  const after = await snap();
  for (const tree of trees) {
    const left: TreeSignalResult = { pid: 0, signalled: [], failed: [] };
    continueFrozen(jobs[results.indexOf(tree.result)].issue, left, after);
    if (left.signalled.length) tree.result.continued = left.signalled;
    if (!tree.leadsGroup) {
      tree.result.untraced =
        "the run does not lead its own process group, so processes that left its tree cannot be traced";
    }
  }
  return results;
}

export function createTreeOps(defaultSnap: Snapshot) {
  return {
    pauseTrees: (jobs: TreeJob[], snap: Snapshot = defaultSnap) =>
      pauseTreesWith(jobs, snap),
    resumeTrees: (jobs: TreeJob[], snap: Snapshot = defaultSnap) =>
      resumeTreesWith(jobs, snap),
    resumeLeftovers: (issues: IssueRef[], snap: Snapshot = defaultSnap) =>
      resumeLeftoversWith(issues, snap),
    stopTrees: (
      jobs: TreeJob[],
      graceMs = 5000,
      snap: Snapshot = defaultSnap,
    ) => stopTreesWith(jobs, graceMs, snap),
  };
}
