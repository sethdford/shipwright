import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  extractDaemonFleetSlice,
  extractEventFleetSlice,
  type FleetPipeline,
  type FleetQueueItem,
  type FleetScale,
  type LogIterations,
} from "./fleet-slices.js";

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
  issue: number;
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

function parseEpochSec(ts: string): number {
  if (!ts) return 0;
  try {
    const ms = new Date(ts).getTime();
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
  } catch {
    return 0;
  }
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

const EMPTY_LOG_ITERATIONS: LogIterations = {
  iteration: 0,
  maxIterations: 20,
  linesWritten: 0,
  testsPassing: false,
};

export function readLogIterationsFromFile(
  logsDir: string,
  issue: number,
): LogIterations {
  const logFile = join(logsDir, `issue-${issue}.log`);
  if (!existsSync(logFile)) return { ...EMPTY_LOG_ITERATIONS };
  try {
    const content = readFileSync(logFile, "utf-8");
    const iters = [...content.matchAll(/Iteration (\d+)\/(\d+)/g)];
    const last = iters.length > 0 ? iters[iters.length - 1] : null;
    const lineMatches = [...content.matchAll(/(\d+) insertions?\(\+\)/g)];
    const linesWritten = lineMatches.reduce((sum, m) => sum + parseInt(m[1], 10), 0);
    const testsPassing =
      content.includes("Tests: passed") ||
      content.toLowerCase().includes("tests passed");
    return {
      iteration: last ? parseInt(last[1], 10) : 0,
      maxIterations: last ? parseInt(last[2], 10) : 20,
      linesWritten,
      testsPassing,
    };
  } catch {
    return { ...EMPTY_LOG_ITERATIONS };
  }
}

function classifyHeartbeatStatus(age: number): AgentInfo["status"] {
  if (age > 120) return "stale";
  if (age > 30) return "idle";
  return "active";
}

function buildJobMap(
  daemonState: Record<string, unknown> | null,
): Record<number, Record<string, unknown>> {
  const jobMap: Record<number, Record<string, unknown>> = {};
  const activeJobs = (daemonState?.active_jobs as Array<Record<string, unknown>>) || [];
  for (const job of activeJobs) {
    const issue = (job.issue as number) || 0;
    if (issue) jobMap[issue] = job;
  }
  return jobMap;
}

function buildAgentRecord(
  id: string,
  hb: Record<string, unknown>,
  jobMap: Record<number, Record<string, unknown>>,
  now: number,
): AgentInfo {
  const issue = (hb.issue as number) || 0;
  const updatedAt = (hb.updated_at as string) || "";
  const hbEpoch = parseEpochSec(updatedAt);
  const age = hbEpoch > 0 ? now - hbEpoch : 9999;
  const job = issue ? jobMap[issue] : undefined;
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
  const jobMap = buildJobMap(deps.daemonState);
  try {
    const rows = deps.queryDbHeartbeats();
    if (rows && rows.length > 0) {
      return rows.map((hb) => buildAgentRecord(String(hb.job_id || ""), hb, jobMap, now));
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
        agents.push(buildAgentRecord(file.replace(".json", ""), hb, jobMap, now));
      } catch {
        /* skip malformed heartbeat files */
      }
    }
  } catch {
    /* heartbeat dir read failed */
  }
  return agents;
}
