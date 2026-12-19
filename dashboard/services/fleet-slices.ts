export interface LogIterations {
  iteration: number;
  maxIterations: number;
  linesWritten: number;
  testsPassing: boolean;
}

export interface FleetPipeline {
  issue: number;
  title: string;
  stage: string;
  elapsed_s: number;
  worktree: string;
  iteration: number;
  maxIterations: number;
  stagesDone: string[];
  linesWritten: number;
  testsPassing: boolean;
  cost?: number;
}

export interface FleetQueueItem {
  issue: number;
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

function parseEpochSec(ts: string): number {
  if (!ts) return 0;
  try {
    const ms = new Date(ts).getTime();
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
  } catch {
    return 0;
  }
}

function mapDaemonPipelines(
  activeJobs: Array<Record<string, unknown>>,
  now: number,
  readLogIterations: (issue: number) => LogIterations,
): FleetPipeline[] {
  return activeJobs.map((job) => {
    const issue = (job.issue as number) || 0;
    const logInfo = readLogIterations(issue);
    return {
      issue,
      title: (job.title as string) || "",
      stage: (job.stage as string) || "build",
      elapsed_s: now - ((job.started_epoch as number) || now),
      worktree: `daemon-issue-${issue}`,
      iteration: logInfo.iteration,
      maxIterations: logInfo.maxIterations,
      stagesDone: [],
      linesWritten: logInfo.linesWritten,
      testsPassing: logInfo.testsPassing,
    };
  });
}

function mapQueueItems(queued: Array<number | Record<string, unknown>>): FleetQueueItem[] {
  return queued.map((q) =>
    typeof q === "number"
      ? { issue: q, title: "", score: 0 }
      : { issue: (q.issue as number) || 0, title: (q.title as string) || "", score: (q.score as number) || 0 },
  );
}

export function extractDaemonFleetSlice(deps: {
  daemonState: Record<string, unknown> | null;
  now: number;
  isPidAlive: (pid: number) => boolean;
  readLogIterations: (issue: number) => LogIterations;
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

export function extractEventFleetSlice(
  events: Array<Record<string, unknown>>,
  pipelines: FleetPipeline[],
  issueCosts: Record<number, number>,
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
  const issueStages: Record<number, string[]> = {};
  let completed = 0;
  let failed = 0;
  for (const e of events) {
    const issue = e.issue as number | undefined;
    if (issue && issue > 0 && e.type === "stage.completed") {
      if (!issueStages[issue]) issueStages[issue] = [];
      issueStages[issue].push(String(e.stage || ""));
    } else if (e.type === "pipeline.completed") {
      if (e.result === "success") completed++;
      else failed++;
    }
  }
  for (const p of pipelines) {
    if (issueStages[p.issue]) p.stagesDone = issueStages[p.issue];
    if (issueCosts[p.issue]) p.cost = issueCosts[p.issue];
  }
  return { scale, completed, failed };
}
