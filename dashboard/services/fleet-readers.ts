import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEpochSec } from "./epoch.js";
import {
  extractDaemonFleetSlice,
  extractEventFleetSlice,
  type FleetPipeline,
  type FleetQueueItem,
  type FleetScale,
  type LogIterations,
} from "./fleet-slices.js";
import type { IssueRef } from "./issue-ref.js";

export {
  extractDaemonFleetSlice,
  extractEventFleetSlice,
  type FleetPipeline,
  type FleetQueueItem,
  type FleetScale,
  type LogIterations,
};

export interface AgentInfo {
  id: string;
  issue: IssueRef;
  title: string;
  machine: string;
  stage: string;
  iteration: number;
  activity: string;
  memory_mb: number;
  cpu_pct: number;
  status: "active" | "idle" | "stale" | "dead";
  heartbeat_age_s: number;
  started_at: string;
  elapsed_s: number;
}

export interface DaemonStateSources {
  queryDbRows: () => {
    active: Array<Record<string, unknown>>;
    completed: Array<Record<string, unknown>>;
  } | null;
  stateFile: string;
}

function mapActiveJobRow(j: Record<string, unknown>): Record<string, unknown> {
  return {
    job_id: j.job_id,
    issue: j.issue_number,
    title: j.title || "",
    stage: j.stage_name || "",
    started_at: j.started_at,
    started_epoch: parseEpochSec(String(j.started_at || "")),
    worktree: j.worktree || "",
    branch: j.branch || "",
    pid: j.pid || 0,
  };
}

export function readDaemonStateFromSources(
  sources: DaemonStateSources,
): Record<string, unknown> | null {
  try {
    const rows = sources.queryDbRows();
    if (rows && (rows.active.length > 0 || rows.completed.length > 0)) {
      return {
        active_jobs: rows.active.map(mapActiveJobRow),
        completed: rows.completed.map((j) => ({
          issue: j.issue_number,
          result: j.result || "",
          duration: j.duration || "",
          completed_at: j.completed_at || "",
        })),
        queued: [] as number[],
      };
    }
  } catch {
    /* fall through to file */
  }
  if (!existsSync(sources.stateFile)) return null;
  try {
    return JSON.parse(readFileSync(sources.stateFile, "utf-8"));
  } catch {
    return null;
  }
}

/** The daemon writes this line before each attempt, and keeps what earlier ones printed. */
const ATTEMPT = "══ Shipwright daemon, attempt ";

/** How far the build loop of the newest attempt is, from what the pipeline prints. */
export function readLogIterationsFromFile(logFile: string): LogIterations {
  let text = "";
  try {
    if (existsSync(logFile)) text = readFileSync(logFile, "utf-8");
  } catch { /* the log went away meanwhile */ }
  const newest = text.slice(Math.max(0, text.lastIndexOf(ATTEMPT)));
  const [, iteration = "0", most = "20"] = [...newest.matchAll(/Iteration (\d+)\/(\d+)/g)].at(-1) ?? [];
  const added = [...newest.matchAll(/Git: \+(\d+) insertions/g)].map(([, lines]) => Number(lines));
  return { iteration: Number(iteration), maxIterations: Number(most), linesWritten: added.reduce((sum, n) => sum + n, 0) };
}

function classifyHeartbeatStatus(age: number): AgentInfo["status"] {
  if (age > 120) return "stale";
  // A run writes every 30 seconds.
  if (age > 45) return "idle";
  return "active";
}

/** The daemon's job behind a heartbeat. With several repositories, only the process tells #7 from #7. */
function jobBehind(
  hb: Record<string, unknown>,
  daemonState: Record<string, unknown> | null,
): Record<string, unknown> | undefined {
  const jobs = (daemonState?.active_jobs as Array<Record<string, unknown>>) || [];
  return jobs.find((job) => job.pid && job.pid === hb.pid) ?? jobs.find((job) => job.issue && job.issue === hb.issue);
}

function buildAgentRecord(
  id: string,
  hb: Record<string, unknown>,
  job: Record<string, unknown> | undefined,
  now: number,
): AgentInfo {
  const issue = ((job?.issue ?? hb.issue) as IssueRef) || 0;
  const updatedAt = (hb.updated_at as string) || "";
  const hbEpoch = parseEpochSec(updatedAt);
  const age = hbEpoch > 0 ? now - hbEpoch : 9999;
  const startedAt = job ? (job.started_at as string) || "" : updatedAt;
  const startEpoch = parseEpochSec(startedAt);
  return {
    id,
    issue,
    title: job ? (job.title as string) || "" : "",
    machine: (hb.machine as string) || "localhost",
    stage: (hb.stage as string) || "",
    iteration: (hb.iteration as number) || 0,
    activity: (hb.last_activity as string) || "",
    memory_mb: (hb.memory_mb as number) || 0,
    cpu_pct: (hb.cpu_pct as number) || 0,
    status: classifyHeartbeatStatus(age),
    heartbeat_age_s: age,
    started_at: startedAt,
    elapsed_s: startEpoch > 0 ? now - startEpoch : 0,
  };
}

export function readAgentsFromSources(deps: {
  daemonState: Record<string, unknown> | null;
  queryDbHeartbeats: () => Array<Record<string, unknown>> | null;
  heartbeatDir: string;
  now?: number;
}): AgentInfo[] {
  const now = deps.now ?? Math.floor(Date.now() / 1000);
  try {
    const rows = deps.queryDbHeartbeats();
    if (rows && rows.length > 0) {
      return rows.map((hb) => buildAgentRecord(String(hb.job_id || ""), hb, jobBehind(hb, deps.daemonState), now));
    }
  } catch {
    /* fall through to file */
  }
  if (!existsSync(deps.heartbeatDir)) return [];
  const agents: AgentInfo[] = [];
  try {
    const files = readdirSync(deps.heartbeatDir).filter((f) => f.endsWith(".json"));
    for (const file of files) {
      try {
        const hb = JSON.parse(readFileSync(join(deps.heartbeatDir, file), "utf-8"));
        agents.push(buildAgentRecord(file.replace(".json", ""), hb, jobBehind(hb, deps.daemonState), now));
      } catch {
        /* skip malformed heartbeat files */
      }
    }
  } catch {
    /* heartbeat dir read failed */
  }
  return agents;
}
