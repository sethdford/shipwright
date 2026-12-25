// Pure process-table parsing and live pipeline tree matching for dashboard run interventions.
// No subprocess execution: subprocess-guards.ts supplies `ps` snapshots and calls these checks.

import { type IssueRef, issueLabel, issueNumber, parseIssueRef } from "./issue-ref";
import { isSignalablePid } from "./machine-validators";

export interface ProcInfo {
  pid: number;
  ppid: number;
  pgid: number;
  uid: number;
  stat: string;
  startMs: number;
  command: string;
}

/** Parses `ps -A -o pid=,ppid=,pgid=,uid=,stat=,lstart=,command=` (C locale; lstart is 5 tokens). */
export function parsePsTable(text: string): ProcInfo[] {
  const out: ProcInfo[] = [];
  for (const line of text.split("\n")) {
    const m = line
      .trim()
      .match(
        /^(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d{4})\s*(.*)$/,
      );
    if (!m) continue;
    const startMs = Date.parse(m[6]);
    if (Number.isNaN(startMs)) continue;
    out.push({
      pid: +m[1],
      ppid: +m[2],
      pgid: +m[3],
      uid: +m[4],
      stat: m[5],
      startMs,
      command: m[7],
    });
  }
  return out;
}

/** This server and every ancestor of it: never signalled, never walked into. */
export function protectedPids(
  table: ProcInfo[],
  self: number = process.pid,
): Set<number> {
  const byPid = new Map(table.map((p) => [p.pid, p]));
  const out = new Set<number>([self, 0, 1]);
  for (let p = byPid.get(self); p && !out.has(p.ppid); p = byPid.get(p.ppid))
    out.add(p.ppid);
  return out;
}

/**
 * The recorded PID and everything under it in one snapshot: descendants, plus members of its
 * process group when it leads one. Root first, parents before children; protected PIDs and
 * their subtrees are left out.
 */
export function processTree(root: number, table: ProcInfo[]): number[] {
  const guard = protectedPids(table);
  if (guard.has(root)) return [];
  const children = new Map<number, number[]>();
  for (const p of table)
    children.set(p.ppid, [...(children.get(p.ppid) ?? []), p.pid]);
  const seen = new Set<number>([root]);
  const order = [root];
  for (let i = 0; i < order.length; i++) {
    for (const c of children.get(order[i]) ?? []) {
      if (!seen.has(c) && !guard.has(c)) {
        seen.add(c);
        order.push(c);
      }
    }
  }
  for (const p of table) {
    if (p.pgid === root && !seen.has(p.pid) && !guard.has(p.pid)) {
      seen.add(p.pid);
      order.push(p.pid);
    }
  }
  return order.filter(isSignalablePid);
}

/**
 * The daemon starts each run as `<scripts>/sw-pipeline.sh start --issue N …` (daemon-dispatch.sh,
 * tmux or background); ps shows it as that, or as `[/bin/]bash <scripts>/sw-pipeline.sh start
 * --issue N …`. The TypeScript daemon starts `<scripts>/sw pipeline start|resume --issue N …`, which
 * becomes `bun <root>/src/cli.ts pipeline …`. Only these shapes match; a script path containing a
 * space fails closed.
 */
const PIPELINE_ARGV =
  /^(?:\S*\/)?(?:(?:ba|z)?sh\s+)?(?:\S*\/)?sw-pipeline(?:\.sh)?\s+start\s+--issue\s+(\d+)(?:\s|$)/;
const TS_PIPELINE_ARGV =
  /^(?:(?:\S*\/)?(?:(?:ba|z)?sh\s+)?\S*\/sw|(?:\S*\/)?bun\s+\S*\/(?:src\/cli\.ts|dist\/cli\.js))\s+pipeline\s+(?:start|resume)\s+--issue\s+(\d+)(?:\s|$)/;

/** Whether a ps command line is the daemon's pipeline for this issue. */
export function isPipelineFor(command: string, issue: number): boolean {
  const line = command.trim();
  const found = PIPELINE_ARGV.exec(line) ?? TS_PIPELINE_ARGV.exec(line);
  return found?.[1] === String(issue);
}

/** Same tolerance the daemon uses for PID reuse. */
const START_SLACK_MS = 60_000;

/**
 * Why the recorded PID must not be signalled, or null when it is the run's process.
 */
export function rootRefusal(
  root: unknown,
  jobStartedAt: unknown,
  issue: unknown,
  table: ProcInfo[],
  uid: number = process.getuid?.() ?? -1,
): string | null {
  if (!isSignalablePid(root)) return `invalid pid ${String(root)}`;
  if (protectedPids(table).has(root))
    return "the dashboard server or one of its parents";
  const proc = table.find((p) => p.pid === root);
  if (!proc) return "not running";
  if (proc.uid !== uid) return "owned by another user";
  const jobStart =
    typeof jobStartedAt === "string" ? Date.parse(jobStartedAt) : NaN;
  if (Number.isNaN(jobStart))
    return "cannot verify the process: the job has no start time";
  if (proc.startMs > jobStart + START_SLACK_MS)
    return "stale pid: the process started after the job";
  const number = parseIssueRef(issue) ? issueNumber(issue) : 0;
  if (!number)
    return "cannot verify the process: the job has no issue number";
  const tree = new Set(processTree(root, table));
  const live = (p: ProcInfo) =>
    tree.has(p.pid) &&
    !/^Z/.test(p.stat) &&
    isPipelineFor(p.command, number);
  if (!table.some(live)) return `no pipeline for ${issueLabel(issue as IssueRef)} under this process`;
  return null;
}
