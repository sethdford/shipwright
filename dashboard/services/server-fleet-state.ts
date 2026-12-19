/** Fleet state, worktree discovery, metrics, cost, and integration readers for dashboard/server.ts. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { availableParallelism, cpus } from "node:os";
import { join } from "node:path";
import type {
  ActivityFeed,
  CostInfo,
  DaemonEvent,
  DoraGrades,
  FleetState,
  LinearStatus,
  MachineInfo,
  MetricsHistory,
  ServerDbApi,
  TimelineEntry,
} from "../types/server.js";
import { buildCostSummary, sumIssueCosts } from "./cost-summary.js";
import { computeDoraGrades } from "./dora-grades.js";
import {
  evaluateBreakerSnapshot,
  isPidAlive,
  mergeChronologicalEvents,
  readDurabilityEvents,
  readProofArtifacts,
} from "./durability-reader.js";
import {
  type AgentInfo,
  extractDaemonFleetSlice,
  extractEventFleetSlice,
  readAgentsFromSources,
  readDaemonStateFromSources,
  readLogIterationsFromFile,
} from "./fleet-readers.js";
import { computeFactoryEconomics } from "./metrics-transforms.js";
import { type PipelineDetail, readPipelineDetail } from "./pipeline-detail.js";
import type { MachinesStore } from "./server-machines-store.js";
import type { TeamStore } from "./server-team-store.js";
import { discoverGitRepoRoot } from "./subprocess-guards.js";
import { computeActivityFeed, computeMetricsHistory, computeTimeline } from "./telemetry-views.js";

const CPU_CORES = (() => {
  try { return availableParallelism(); } catch { return cpus().length || 8; }
})();

export const MODEL_PRICING: Record<string, { input: number; output: number }> = {
  opus: { input: 15, output: 75 },
  sonnet: { input: 3, output: 15 },
  haiku: { input: 0.25, output: 1.25 },
};

export function readFileOr(filePath: string, fallback: string): string {
  try {
    if (existsSync(filePath)) return readFileSync(filePath, "utf-8");
  } catch { /* ignore */ }
  return fallback;
}

export function stripAnsi(content: string): string {
  return content.replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g"), "");
}

function readLegacyJsonlEvents(eventsFile: string, limit: number): DaemonEvent[] {
  if (!existsSync(eventsFile)) return [];
  try {
    const content = readFileSync(eventsFile, "utf-8").trim();
    if (!content) return [];
    return content
      .split("\n")
      .slice(-limit)
      .filter((l) => l.trim())
      .map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter(Boolean) as DaemonEvent[];
  } catch {
    return [];
  }
}

function readMergedEvents(db: ServerDbApi, eventsFile: string, limit: number): DaemonEvent[] {
  let legacy = db.queryEvents(0, limit);
  if (legacy.length === 0) legacy = readLegacyJsonlEvents(eventsFile, limit);
  const durable = readDurabilityEvents(0, limit);
  return durable.length > 0 ? mergeChronologicalEvents(legacy, durable, limit) : legacy;
}

function resolveWorktree(relative: string, daemonState: Record<string, unknown> | null): string | null {
  const candidates: string[] = [];
  const repoEnv = process.env.SHIPWRIGHT_REPO || process.env.VOICEAI_REPO;
  if (repoEnv) candidates.push(join(repoEnv, relative));
  const activeJobs = (daemonState?.active_jobs as Array<Record<string, unknown>>) || [];
  for (const job of activeJobs) {
    const repo = (job.repo as string) || "";
    if (repo) candidates.push(join(repo, relative));
  }
  const gitRoot = discoverGitRepoRoot();
  if (gitRoot) candidates.push(join(gitRoot, relative));
  return candidates.find((c) => existsSync(c)) ?? null;
}

function locateWorktreeBase(issue: number, daemonState: Record<string, unknown> | null): string | null {
  if (!daemonState) return null;
  const activeJobs = (daemonState.active_jobs as Array<Record<string, unknown>>) || [];
  for (const job of activeJobs) {
    if ((job.issue as number) !== issue) continue;
    const wt = (job.worktree as string) || "";
    const repo = (job.repo as string) || "";
    if (wt) return repo ? join(repo, wt) : resolveWorktree(wt, daemonState);
  }
  return resolveWorktree(`.worktrees/daemon-issue-${issue}`, daemonState);
}

function readMemoryDirFiles(memoryDir: string, filename: string): unknown[] {
  if (!existsSync(memoryDir)) return [];
  const results: unknown[] = [];
  try {
    for (const sub of readdirSync(memoryDir)) {
      const filePath = join(memoryDir, sub, filename);
      if (!existsSync(filePath)) continue;
      try {
        const parsed = JSON.parse(readFileSync(filePath, "utf-8"));
        if (Array.isArray(parsed)) results.push(...parsed);
        else results.push(parsed);
      } catch { /* skip malformed */ }
    }
  } catch { /* ignore */ }
  return results;
}

function readLinearConfig(home: string, githubPat: string, dashboardRepo: string): LinearStatus {
  const hasEnvKey = !!process.env.LINEAR_API_KEY;
  const configPath = join(home, ".shipwright", "tracker-config.json");
  const hasConfigFile = existsSync(configPath);
  let linkedIssues: Record<string, unknown> = {};
  let workspace = process.env.LINEAR_WORKSPACE || undefined;
  let teamId = process.env.LINEAR_TEAM_ID || undefined;
  if (hasConfigFile) {
    try {
      const cfg = JSON.parse(readFileSync(configPath, "utf-8"));
      linkedIssues = (cfg.linked_issues as Record<string, unknown>) || {};
      workspace = (cfg.workspace as string) || workspace;
      teamId = (cfg.team_id as string) || (cfg.teamId as string) || teamId;
    } catch { /* ignore */ }
  }
  const ghConnected = Boolean(githubPat || dashboardRepo || existsSync(join(home, ".config", "gh", "hosts.yml")));
  return {
    configured: hasEnvKey || hasConfigFile,
    configSource: hasEnvKey ? "env" : hasConfigFile ? "file" : "none",
    workspace,
    team_id: teamId,
    github_connected: ghConnected,
    linkedIssues,
  };
}

function buildCostInfo(db: ServerDbApi, costsFile: string, budgetFile: string, events: DaemonEvent[]): CostInfo {
  let dbToday: { total: number; count: number } | null = null;
  let dbTotal: number | null = null;
  let dbDailyBudget: number | null = null;
  try {
    if (db.getDb()) {
      dbToday = db.queryCostsToday();
      dbTotal = db.queryTotalCost();
      dbDailyBudget = db.queryBudget().dailyBudget;
    }
  } catch { /* fall through to file */ }
  return buildCostSummary({ costsFile, budgetFile, dbToday, dbTotal, dbDailyBudget, events });
}

function createGhCache(): <T>(key: string, fn: () => T) => T {
  const cache = new Map<string, { data: unknown; ts: number }>();
  const ttlMs = 30_000;
  return <T>(key: string, fn: () => T): T => {
    const now = Date.now();
    const cached = cache.get(key);
    if (cached && now - cached.ts < ttlMs) return cached.data as T;
    if (cache.size > 50) {
      for (const [k, v] of cache) if (now - v.ts > ttlMs) cache.delete(k);
    }
    const data = fn();
    cache.set(key, { data, ts: now });
    return data;
  };
}

export interface FleetStateService {
  readonly daemonStatePath: string;
  readonly logsDir: string;
  readonly heartbeatDir: string;
  readonly budgetFile: string;
  readonly memoryDir: string;
  readonly modelPricing: Record<string, { input: number; output: number }>;
  readFileOr: typeof readFileOr;
  stripAnsi: typeof stripAnsi;
  readEvents(limit?: number): DaemonEvent[];
  readDaemonState(): Record<string, unknown> | null;
  getCostInfo(): CostInfo;
  getAgents(): AgentInfo[];
  getMachines(): MachineInfo[];
  getFleetState(): FleetState;
  findWorktreeBase(issue: number): string | null;
  getPipelineDetail(issue: number): PipelineDetail;
  getMetricsHistory(doraPeriodDays?: number): MetricsHistory;
  calculateDoraGrades(events: DaemonEvent[], periodDays: number): DoraGrades;
  getTimeline(rangeHours: number): TimelineEntry[];
  getPlanContent(issue: number): { content: string };
  getActivityFeed(limit: number, offset: number, typeFilter: string, issueFilter: string): ActivityFeed;
  getLinearStatus(): LinearStatus;
  ghCached<T>(key: string, fn: () => T): T;
  readMemoryFiles(filename: string): unknown[];
  activeJob(issue: number): Record<string, unknown> | null;
}

function assembleFleetState(
  events: DaemonEvent[],
  daemonState: Record<string, unknown> | null,
  costInfo: CostInfo,
  costsFile: string,
  logsDir: string,
  agents: AgentInfo[],
  machines: MachineInfo[],
  teamStore: TeamStore,
): FleetState {
  const now = Math.floor(Date.now() / 1000);
  const breaker = evaluateBreakerSnapshot(events);
  const economics = computeFactoryEconomics(events, costInfo.today_spent);
  const daemonSlice = extractDaemonFleetSlice({
    daemonState,
    now,
    isPidAlive,
    readLogIterations: (issue) => readLogIterationsFromFile(logsDir, issue),
  });
  const eventSlice = extractEventFleetSlice(events, daemonSlice.pipelines, sumIssueCosts(events, costsFile));
  const state: FleetState = {
    timestamp: new Date().toISOString(),
    daemon: { ...daemonSlice.daemon, paused: breaker.paused },
    pipelines: daemonSlice.pipelines,
    queue: daemonSlice.queue,
    events: events.slice(-25),
    scale: eventSlice.scale,
    metrics: { cpuCores: CPU_CORES, completed: eventSlice.completed, failed: eventSlice.failed },
    agents,
    machines,
    cost: costInfo,
    dora: computeDoraGrades(events, 7),
    breaker,
    economics,
  };
  if (teamStore.developerRegistry.size > 0) state.team = teamStore.getTeamState();
  return state;
}

function fleetPaths(home: string) {
  const dir = join(home, ".shipwright");
  return {
    eventsFile: join(dir, "events.jsonl"),
    daemonStatePath: join(dir, "daemon-state.json"),
    logsDir: join(dir, "logs"),
    heartbeatDir: join(dir, "heartbeats"),
    costsFile: join(dir, "costs.json"),
    budgetFile: join(dir, "budget.json"),
    memoryDir: join(dir, "memory"),
  };
}

export function createFleetStateService(opts: {
  home: string;
  db: ServerDbApi;
  machinesStore: MachinesStore;
  teamStore: TeamStore;
  githubPat: string;
  dashboardRepo: string;
}): FleetStateService {
  const p = fleetPaths(opts.home);
  const readEvents = (limit = 1000) => readMergedEvents(opts.db, p.eventsFile, limit);
  const readDaemonState = () =>
    readDaemonStateFromSources({
      queryDbRows: () => (opts.db.getDb() ? { active: opts.db.queryJobs("active"), completed: opts.db.queryCompletedJobs() } : null),
      stateFile: p.daemonStatePath,
    });
  const getCostInfo = () => buildCostInfo(opts.db, p.costsFile, p.budgetFile, readEvents(500));
  const getAgents = () =>
    readAgentsFromSources({ daemonState: readDaemonState(), queryDbHeartbeats: () => (opts.db.getDb() ? opts.db.queryHeartbeats() : null), heartbeatDir: p.heartbeatDir });
  const getMachines = () => opts.machinesStore.getMachines(getAgents());
  const findWorktreeBase = (issue: number) => locateWorktreeBase(issue, readDaemonState());

  return {
    ...p, modelPricing: MODEL_PRICING, readFileOr, stripAnsi, readEvents, readDaemonState,
    getCostInfo, getAgents, getMachines, findWorktreeBase, calculateDoraGrades: computeDoraGrades,
    ghCached: createGhCache(),
    getFleetState: () => assembleFleetState(readEvents(), readDaemonState(), getCostInfo(), p.costsFile, p.logsDir, getAgents(), getMachines(), opts.teamStore),
    getPipelineDetail: (issue) => readPipelineDetail({ issue, events: readEvents(), daemonState: readDaemonState(), worktreeBase: findWorktreeBase(issue), readProofArtifacts }),
    getMetricsHistory: (days = 7) => computeMetricsHistory(readEvents(), days, getCostInfo().today_spent),
    getTimeline: (hours) => computeTimeline(readEvents(), readDaemonState(), hours),
    getPlanContent: (issue) => { const wt = findWorktreeBase(issue); return { content: wt ? readFileOr(join(wt, ".claude", "pipeline-artifacts", "plan.md"), "") : "" }; },
    getActivityFeed: (limit, offset, typeFilter, issueFilter) => computeActivityFeed(readEvents(), readDaemonState(), limit, offset, typeFilter, issueFilter),
    getLinearStatus: () => readLinearConfig(opts.home, opts.githubPat, opts.dashboardRepo),
    readMemoryFiles: (filename) => readMemoryDirFiles(p.memoryDir, filename),
    activeJob: (issue) => ((readDaemonState()?.active_jobs as Array<Record<string, unknown>>) || []).find((j) => (j.issue as number) === issue) ?? null,
  };
}
