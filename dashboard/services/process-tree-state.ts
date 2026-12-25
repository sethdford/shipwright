// Process-tree membership tracking and in-memory frozen-leftover registry.

import type { IssueRef } from "./issue-ref";
import { type Signal, signalPid } from "./machine-validators";
import { type ProcInfo, protectedPids } from "./process-tree-matcher";

export interface TreeSignalResult {
  pid: number;
  signalled: number[];
  failed: Array<{ pid: number; error: string }>;
  refused?: string;
  killed?: number[];
  untraced?: string;
  wasPaused?: boolean;
  continued?: number[];
}

export interface TreeJob {
  root: unknown;
  startedAt: unknown;
  issue: unknown;
}

export type Snapshot = () => Promise<ProcInfo[]>;

export const isStopped = (p: ProcInfo): boolean => /^[Tt]/.test(p.stat);

/** Members of one run's tree, keyed by PID and start time so a recycled PID never matches. */
export class Tree {
  private readonly members = new Map<number, number>();
  private readonly groups = new Map<number, number>();
  readonly stopped: ProcInfo[] = [];
  readonly leadsGroup: boolean;
  readonly result: TreeSignalResult;

  constructor(
    readonly root: number,
    table: ProcInfo[],
  ) {
    const proc = table.find((p) => p.pid === root);
    this.members.set(root, proc?.startMs ?? 0);
    this.leadsGroup = proc?.pgid === root;
    this.result = { pid: root, signalled: [], failed: [] };
  }

  /** Live members in this snapshot, parents first, after adding any new children. */
  live(table: ProcInfo[]): ProcInfo[] {
    const guard = protectedPids(table);
    const byPid = new Map(table.map((p) => [p.pid, p]));
    for (const [pid, start] of this.members) {
      if (byPid.get(pid)?.startMs !== start) this.members.delete(pid);
    }
    const inUse = new Set(table.map((p) => p.pgid));
    for (const [g, start] of this.groups) {
      const leader = byPid.get(g);
      if (!inUse.has(g) || (leader && leader.startMs !== start))
        this.groups.delete(g);
    }
    for (const p of table) {
      if (this.members.has(p.pid) && p.pgid === p.pid)
        this.groups.set(p.pid, p.startMs);
    }
    for (let grew = true; grew;) {
      grew = false;
      for (const p of table) {
        if (this.members.has(p.pid) || guard.has(p.pid)) continue;
        if (this.members.has(p.ppid) || this.groups.has(p.pgid)) {
          this.members.set(p.pid, p.startMs);
          if (p.pgid === p.pid) this.groups.set(p.pid, p.startMs);
          grew = true;
        }
      }
    }
    return [...this.members.keys()]
      .map((pid) => byPid.get(pid) as ProcInfo)
      .filter((p) => !/^Z/.test(p.stat));
  }

  /** Sends a signal; a process that already exited (ESRCH) is gone, not a failure. */
  send(p: ProcInfo, signal: Signal, record = true): boolean {
    try {
      signalPid(p.pid, signal);
      if (signal === "SIGSTOP" && !isStopped(p)) this.stopped.push(p);
      if (record && !this.result.signalled.includes(p.pid))
        this.result.signalled.push(p.pid);
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ESRCH") return false;
      this.result.failed.push({
        pid: p.pid,
        error: String((err as Error).message ?? err),
      });
      return false;
    }
  }
}

/** What pauseTrees stopped, per issue, by PID and start time (in-memory only). */
const frozen = new Map<IssueRef, Map<number, number>>();

export function rememberFrozen(
  jobs: TreeJob[],
  results: TreeSignalResult[],
  trees: Tree[],
): void {
  for (const tree of trees) {
    const issue = jobs[results.indexOf(tree.result)].issue as IssueRef;
    const m = frozen.get(issue) ?? new Map<number, number>();
    for (const p of tree.stopped) m.set(p.pid, p.startMs);
    if (m.size) frozen.set(issue, m);
  }
}

/** Continues what pause froze for this issue that is still that process and stopped. */
export function continueFrozen(
  issue: unknown,
  result: TreeSignalResult,
  table: ProcInfo[],
): void {
  const m = frozen.get(issue as IssueRef);
  if (!m) return;
  for (const [pid, start] of m) {
    const p = table.find((q) => q.pid === pid);
    if (p?.startMs === start && isStopped(p)) {
      try {
        signalPid(pid, "SIGCONT");
        if (!result.signalled.includes(pid)) result.signalled.push(pid);
      } catch (err) {
        result.failed.push({
          pid,
          error: String((err as Error).message ?? err),
        });
        continue;
      }
    }
    m.delete(pid);
  }
  if (!m.size) frozen.delete(issue as IssueRef);
}
