/** Fleet state, worktree discovery, metrics, cost, and integration readers for dashboard/server.ts. */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { availableParallelism, cpus } from "node:os";
import { isAbsolute, join } from "node:path";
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
  readProofArtifacts,
} from "./durability-reader.js";
import { eventLogPath, readEventLog } from "./event-log.js";
import type { FactoryFeed, FeedReader } from "./factory-feed.js";
import {
  type AgentInfo,
  extractDaemonFleetSlice,
  extractEventFleetSlice,
  readAgentsFromSources,
  readDaemonStateFromSources,
  readLogIterationsFromFile,
} from "./fleet-readers.js";
import { createGhCache } from "./gh-cache.js";
import { type IssueRef, issueNumber } from "./issue-ref.js";
import { computeFactoryEconomics } from "./metrics-transforms.js";
import { type PipelineDetail, readPipelineDetail } from "./pipeline-detail.js";
import type { MachinesStore } from "./server-machines-store.js";
import type { TeamStore } from "./server-team-store.js";
import { readFileOr } from "./shipwright-files.js";
import { discoverGitRepoRoot } from "./subprocess-guards.js";
import { computeActivityFeed, computeMetricsHistory, computeTimeline } from "./telemetry-views.js";
import { evaluateUsageLimit } from "./usage-limit-snapshot.js";

const CPU_CORES = (() => {
  try { return availableParallelism(); } catch { return cpus().length || 8; }
})();

export const MODEL_PRICING: Record<string, { input: number; output: number }> = {
  opus: { input: 15, output: 75 },
  sonnet: { input: 3, output: 15 },
  haiku: { input: 0.25, output: 1.25 },
};

export function stripAnsi(content: string): string {
  return content.replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g"), "");
}

/** The feed holds both logs. The files of an older version count only while it has nothing. */
function readRunEvents(feed: FactoryFeed | null, db: ServerDbApi, eventsFile: string, limit: number): DaemonEvent[] {
  if (feed && feed.events.length > 0) return feed.events.slice(-limit);
  const older = db.queryEvents(0, limit);
  return older.length > 0 ? older : readEventLog(eventsFile).slice(-limit);
}

const listOf = (state: Record<string, unknown> | null, name: string) => (state?.[name] as Array<Record<string, unknown>> | undefined) ?? [];

/** The job of an issue that runs, or the last one that ended. */
const jobOf = (issue: IssueRef, state: Record<string, unknown> | null) =>
  [...listOf(state, "active_jobs"), ...listOf(state, "recent_completions")].find((job) => job.issue === issue);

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

function locateWorktreeBase(issue: IssueRef, daemonState: Record<string, unknown> | null): string | null {
  if (!daemonState) return null;
  const job = jobOf(issue, daemonState);
  const wt = (job?.worktree as string) || "";
  const repo = (job?.repo as string) || "";
  if (isAbsolute(wt)) return wt;
  if (wt) return repo ? join(repo, wt) : resolveWorktree(wt, daemonState);
  return resolveWorktree(`.worktrees/daemon-issue-${issueNumber(issue)}`, daemonState);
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

function buildCostInfo(db: ServerDbApi, costsFile: string, budgetFile: string, events: DaemonEvent[], feed: FactoryFeed | null): CostInfo {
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
  return buildCostSummary({ costsFile, budgetFile, dbToday, dbTotal, dbDailyBudget, events, feed });
}

export interface FleetStateService {
  readonly daemonStatePath: string;
  /** What the pipeline of an issue prints. */
  logFileOf(issue: IssueRef): string;
  readonly heartbeatDir: string;
  readonly budgetFile: string;
  readonly memoryDir: string;
  /** The newest answer of `shipwright dashboard feed`; null before the first one. */
  told(): FactoryFeed | null;
  readonly modelPricing: Record<string, { input: number; output: number }>;
  readFileOr: typeof readFileOr;
  stripAnsi: typeof stripAnsi;
  readEvents(limit?: number): DaemonEvent[];
  readDaemonState(): Record<string, unknown> | null;
  getCostInfo(): CostInfo;
  getAgents(): AgentInfo[];
  getMachines(): MachineInfo[];
  getFleetState(): FleetState;
  findWorktreeBase(issue: IssueRef): string | null;
  getPipelineDetail(issue: IssueRef): PipelineDetail;
  getMetricsHistory(doraPeriodDays?: number): MetricsHistory;
  calculateDoraGrades(events: DaemonEvent[], periodDays: number): DoraGrades;
  getTimeline(rangeHours: number): TimelineEntry[];
  getPlanContent(issue: IssueRef): { content: string };
  getActivityFeed(limit: number, offset: number, typeFilter: string, issueFilter: string): ActivityFeed;
  getLinearStatus(): LinearStatus;
  ghCached<T>(key: string, fn: () => T): T;
  readMemoryFiles(filename: string): unknown[];
  activeJob(issue: IssueRef): Record<string, unknown> | null;
}

function assembleFleetState(
  events: DaemonEvent[],
  daemonState: Record<string, unknown> | null,
  costInfo: CostInfo,
  costsFile: string,
  logFileOf: (issue: IssueRef) => string,
  agents: AgentInfo[],
  machines: MachineInfo[],
  teamStore: TeamStore,
  feed: FactoryFeed | null,
): FleetState {
  const now = Math.floor(Date.now() / 1000);
  const breaker = evaluateBreakerSnapshot(events);
  const economics = computeFactoryEconomics(events);
  const daemonSlice = extractDaemonFleetSlice({
    daemonState,
    now,
    isPidAlive,
    readLogIterations: (issue) => readLogIterationsFromFile(logFileOf(issue)),
  });
  const eventSlice = extractEventFleetSlice(events, daemonSlice.pipelines, sumIssueCosts(events, costsFile, feed));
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
    dora: computeDoraGrades(events, 7), breaker,
    usageLimit: evaluateUsageLimit(events, feed?.usage_limit),
    economics,
    waiting: feed?.waiting ?? [],
  };
  if (teamStore.developerRegistry.size > 0) state.team = teamStore.getTeamState();
  return state;
}

function fleetPaths(home: string) {
  const dir = join(home, ".shipwright");
  return {
    eventsFile: eventLogPath(home),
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
  feed: FeedReader;
  machinesStore: MachinesStore;
  teamStore: TeamStore;
  githubPat: string;
  dashboardRepo: string;
}): FleetStateService {
  const p = fleetPaths(opts.home);
  const readEvents = (limit = 5000) => readRunEvents(opts.feed.latest(), opts.db, p.eventsFile, limit);
  const readDaemonState = () =>
    opts.feed.latest()?.daemon ?? readDaemonStateFromSources({
      queryDbRows: () => (opts.db.getDb() ? { active: opts.db.queryJobs("active"), completed: opts.db.queryCompletedJobs() } : null),
      stateFile: p.daemonStatePath,
    });
  const getCostInfo = () => buildCostInfo(opts.db, p.costsFile, p.budgetFile, readEvents(500), opts.feed.latest());
  const getAgents = () =>
    readAgentsFromSources({ daemonState: readDaemonState(), queryDbHeartbeats: () => (opts.db.getDb() ? opts.db.queryHeartbeats() : null), heartbeatDir: p.heartbeatDir });
  const getMachines = () => opts.machinesStore.getMachines(getAgents());
  const logFileOf = (issue: IssueRef) =>
    (jobOf(issue, readDaemonState())?.log as string | undefined) ?? join(p.logsDir, `issue-${issueNumber(issue)}.log`);
  const findWorktreeBase = (issue: IssueRef) => locateWorktreeBase(issue, readDaemonState());

  return {
    ...p, modelPricing: MODEL_PRICING, readFileOr, stripAnsi, readEvents, readDaemonState, logFileOf,
    getCostInfo, getAgents, getMachines, findWorktreeBase, calculateDoraGrades: computeDoraGrades,
    ghCached: createGhCache(),
    getFleetState: () => assembleFleetState(readEvents(), readDaemonState(), getCostInfo(), p.costsFile, logFileOf, getAgents(), getMachines(), opts.teamStore, opts.feed.latest()),
    getPipelineDetail: (issue) => readPipelineDetail({ issue, events: readEvents(), daemonState: readDaemonState(), worktreeBase: findWorktreeBase(issue), readProofArtifacts }),
    getMetricsHistory: (days = 7) => computeMetricsHistory(readEvents(), days),
    getTimeline: (hours) => computeTimeline(readEvents(), readDaemonState(), hours),
    getPlanContent: (issue) => { const wt = findWorktreeBase(issue); return { content: wt ? readFileOr(join(wt, ".claude", "pipeline-artifacts", "plan.md"), "") : "" }; },
    getActivityFeed: (limit, offset, typeFilter, issueFilter) => computeActivityFeed(readEvents(), readDaemonState(), limit, offset, typeFilter, issueFilter),
    getLinearStatus: () => readLinearConfig(opts.home, opts.githubPat, opts.dashboardRepo),
    told: () => opts.feed.latest(),
    readMemoryFiles: (filename) => readMemoryDirFiles(p.memoryDir, filename),
    activeJob: (issue) => listOf(readDaemonState(), "active_jobs").find((j) => j.issue === issue) ?? null,
  };
}
