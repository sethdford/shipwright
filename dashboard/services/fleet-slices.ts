import { parseEpochSec } from "./epoch.js";
import { type IssueRef, issueNumber } from "./issue-ref.js";

export interface LogIterations {
  iteration: number;
  maxIterations: number;
  linesWritten: number;
}

export interface FleetPipeline {
  issue: IssueRef;
  title: string;
  stage: string;
  elapsed_s: number;
  worktree: string;
  iteration: number;
  maxIterations: number;
  stagesDone: string[];
  linesWritten: number;
  /** Absent until the run has tested its change. */
  testsPassing?: boolean;
  cost?: number;
}

export interface FleetQueueItem {
  issue: IssueRef;
  title: string;
  score: number;
}

export interface FleetScale {
  from?: number;
  to?: number;
  maxByCpu?: number;
  maxByMem?: number;
  maxByBudget?: number;
  cpuCores?: number;
  availMemGb?: number;
}

function mapDaemonPipelines(
  activeJobs: Array<Record<string, unknown>>,
  now: number,
  readLogIterations: (issue: IssueRef) => LogIterations,
): FleetPipeline[] {
  return activeJobs.map((job) => {
    const issue = (job.issue as IssueRef) || 0;
    const logInfo = readLogIterations(issue);
    return {
      issue,
      title: (job.title as string) || "",
      stage: (job.stage as string) || "build",
      elapsed_s: now - ((job.started_epoch as number) || now),
      worktree: `daemon-issue-${issueNumber(issue)}`,
      iteration: logInfo.iteration,
      maxIterations: logInfo.maxIterations,
      stagesDone: [],
      linesWritten: logInfo.linesWritten,
    };
  });
}

function mapQueueItems(queued: Array<number | Record<string, unknown>>): FleetQueueItem[] {
  return queued.map((q) =>
    typeof q === "number"
      ? { issue: q, title: "", score: 0 }
      : { issue: (q.issue as IssueRef) || 0, title: (q.title as string) || "", score: (q.score as number) || 0 },
  );
}

export function extractDaemonFleetSlice(deps: {
  daemonState: Record<string, unknown> | null;
  now: number;
  isPidAlive: (pid: number) => boolean;
  readLogIterations: (issue: IssueRef) => LogIterations;
}): {
  daemon: { running: boolean; pid: number | null; uptime_s: number; maxParallel: number; pollInterval: number };
  pipelines: FleetPipeline[];
  queue: FleetQueueItem[];
} {
  const ds = deps.daemonState;
  const daemon = { running: false, pid: null as number | null, uptime_s: 0, maxParallel: 2, pollInterval: 30 };
  if (!ds) return { daemon, pipelines: [], queue: [] };
  const pid = (ds.pid as number) || null;
  daemon.pid = pid;
  daemon.running = pid ? deps.isPidAlive(pid) : false;
  daemon.maxParallel = (ds.max_parallel as number) || 2;
  daemon.pollInterval = (ds.poll_interval as number) || 30;
  const startedEpoch = parseEpochSec(String(ds.started_at || ""));
  if (startedEpoch > 0) daemon.uptime_s = deps.now - startedEpoch;
  return {
    daemon,
    pipelines: mapDaemonPipelines((ds.active_jobs as Array<Record<string, unknown>>) || [], deps.now, deps.readLogIterations),
    queue: mapQueueItems((ds.queued as Array<number | Record<string, unknown>>) || []),
  };
}

/** What the newest run of an issue did: an earlier one may have come further. */
function newestRun(events: ReadonlyArray<Record<string, unknown>>, issue: IssueRef) {
  const own = events.filter((e) => e.issue === issue);
  return own.slice(Math.max(0, own.map((e) => e.type).lastIndexOf("pipeline.started")));
}

export function extractEventFleetSlice(
  events: Array<Record<string, unknown>>,
  pipelines: FleetPipeline[],
  issueCosts: Readonly<Record<IssueRef, number>>,
): { scale: FleetScale; completed: number; failed: number } {
  let scale: FleetScale = {};
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.type === "daemon.scale") {
      scale = {
        from: e.from as number | undefined,
        to: e.to as number | undefined,
        maxByCpu: e.max_by_cpu as number | undefined,
        maxByMem: e.max_by_mem as number | undefined,
        maxByBudget: e.max_by_budget as number | undefined,
        cpuCores: e.cpu_cores as number | undefined,
        availMemGb: e.avail_mem_gb as number | undefined,
      };
      break;
    }
  }
  const ended = events.filter((e) => e.type === "pipeline.completed");
  const completed = ended.filter((e) => e.result === "success").length;
  const failed = ended.length - completed;
  for (const p of pipelines) {
    const run = newestRun(events, p.issue);
    p.stagesDone = run.filter((e) => e.type === "stage.completed").map((e) => String(e.stage || ""));
    const tested = run.filter((e) => e.stage === "test" && /^stage\.(completed|failed)$/.test(String(e.type))).at(-1);
    if (tested) p.testsPassing = tested.type === "stage.completed";
    if (issueCosts[p.issue]) p.cost = issueCosts[p.issue];
  }
  return { scale, completed, failed };
}
