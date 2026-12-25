/** Shared server-side types for the Shipwright dashboard server and services. */

import type { BreakerSnapshot } from "../services/durability-reader.js";
import type { AgentInfo } from "../services/fleet-readers.js";
import type { IssueRef } from "../services/issue-ref.js";
import type { FactoryEconomics } from "../services/metrics-transforms.js";
import type { UsageLimitSnapshot } from "../services/usage-limit-snapshot.js";

export interface DaemonEvent {
  ts: string;
  ts_epoch?: number;
  type: string;
  issue?: IssueRef;
  stage?: string;
  duration_s?: number;
  pid?: number;
  issues_found?: number;
  active?: number;
  from?: number;
  to?: number;
  max_by_cpu?: number;
  max_by_mem?: number;
  max_by_budget?: number;
  cpu_cores?: number;
  avail_mem_gb?: number;
  result?: string;
  [key: string]: unknown;
}

export interface Pipeline {
  issue: IssueRef;
  title: string;
  stage: string;
  elapsed_s: number;
  worktree: string;
  iteration: number;
  maxIterations: number;
  stagesDone: string[];
  linesWritten: number;
  testsPassing?: boolean;
  cost?: number;
}

export interface QueueItem {
  issue: IssueRef;
  title: string;
  score: number;
}

export interface DoraMetric {
  value: number;
  unit: string;
  grade: "Elite" | "High" | "Medium" | "Low" | "N/A";
}

export interface DoraGrades {
  deploy_freq: DoraMetric;
  lead_time: DoraMetric;
  cfr: DoraMetric;
  mttr: DoraMetric;
  rework_rate?: DoraMetric;
}

export interface ConnectedDeveloper {
  developer_id: string;
  machine_name: string;
  hostname: string;
  platform: string;
  last_heartbeat: number;
  daemon_running: boolean;
  daemon_pid: number | null;
  active_jobs: Array<{ issue: IssueRef; title: string; stage: string }>;
  queued: number[];
  events_since: number;
}

export interface TeamState {
  developers: Array<ConnectedDeveloper & { _presence?: string }>;
  total_online: number;
  total_active_pipelines: number;
  total_queued: number;
}

export interface MachineInfo {
  name: string;
  host: string;
  role: string;
  max_workers: number;
  active_workers: number;
  registered_at: string;
  ssh_user?: string;
  shipwright_path?: string;
  status: "online" | "degraded" | "offline";
  health: {
    daemon_running: boolean;
    heartbeat_count: number;
    last_heartbeat_s_ago: number;
  };
}

export interface MachinesFileData {
  machines: Array<Record<string, unknown>>;
}

export interface CostInfo {
  total_spent?: number;
  today_spent: number;
  daily_budget: number;
  pct_used: number;
}

export interface FleetState {
  timestamp: string;
  daemon: {
    running: boolean;
    paused?: boolean;
    pid: number | null;
    uptime_s: number;
    maxParallel: number;
    pollInterval: number;
  };
  pipelines: Pipeline[];
  queue: QueueItem[];
  events: DaemonEvent[];
  scale: {
    from?: number;
    to?: number;
    maxByCpu?: number;
    maxByMem?: number;
    maxByBudget?: number;
    cpuCores?: number;
    availMemGb?: number;
  };
  metrics: { cpuCores: number; completed: number; failed: number };
  agents: AgentInfo[];
  machines: MachineInfo[];
  cost: CostInfo;
  dora: DoraGrades;
  breaker?: BreakerSnapshot;
  usageLimit?: UsageLimitSnapshot;
  economics?: FactoryEconomics;
  team?: TeamState;
  /** Runs that wait for a person to approve a stage. */
  waiting?: readonly { issue: IssueRef; title: string; stage: string; requested_at: string }[];
}

export interface HealthResponse {
  status: "ok";
  uptime_s: number;
  connections: number;
}

export interface Session {
  githubUser: string;
  accessToken: string;
  avatarUrl: string;
  isAdmin: boolean;
  role: "viewer" | "operator" | "admin";
  expiresAt: number;
}

export type AuthMode = "oauth" | "pat" | "none";

export interface NotificationConfig {
  enabled: boolean;
  webhooks: Array<{
    url: string;
    label: string;
    events: string[];
    created_at: string;
  }>;
}

export interface RBACConfig {
  default_role: "viewer" | "operator" | "admin";
  users: Record<string, "viewer" | "operator" | "admin">;
}

export interface MetricsHistory {
  success_rate: number;
  avg_duration_s: number;
  throughput_per_hour: number;
  total_completed: number;
  total_failed: number;
  stage_durations: Record<string, number>;
  daily_counts: Array<{ date: string; completed: number; failed: number }>;
  dora_grades: DoraGrades;
  economics?: FactoryEconomics;
}

export interface TimelineEntry {
  issue: IssueRef;
  title: string;
  segments: Array<{
    stage: string;
    start: string;
    end: string | null;
    status: "complete" | "running" | "waiting" | "failed";
  }>;
}

export interface ActivityEvent extends DaemonEvent {
  issueTitle?: string;
}

export interface ActivityFeed {
  events: ActivityEvent[];
  total: number;
  hasMore: boolean;
}

export interface LinearStatus {
  configured: boolean;
  configSource: string;
  workspace?: string;
  team_id?: string;
  github_connected: boolean;
  linkedIssues: Record<string, unknown>;
}

export interface InviteTokenRecord {
  token: string;
  created_at: string;
  expires_at: string;
}

export type ServerJoinTokenRecord = Record<string, unknown> & {
  token: string;
  used?: boolean;
};

export type WsData = { type?: string; lastEventId?: number } | undefined;

export interface ServerDbConn {
  query(sql: string): { get(): unknown };
}

export interface ServerDbApi {
  getDb(): ServerDbConn | null;
  queryEventsByIdGreaterThan(afterId: number, limit?: number): Array<Record<string, unknown>>;
  queryEvents(since?: number, limit?: number): DaemonEvent[];
  queryJobs(status?: string): Array<Record<string, unknown>>;
  queryCompletedJobs(): Array<Record<string, unknown>>;
  queryCostsToday(): { total: number; count: number };
  queryTotalCost(): number;
  queryHeartbeats(): Array<Record<string, unknown>>;
  queryBudget(): { dailyBudget: number };
  close(): void;
}
