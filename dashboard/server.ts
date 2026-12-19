import {
  readFileSync,
  readdirSync,
  writeFileSync,
  renameSync,
  mkdirSync,
  existsSync,
  unlinkSync,
  appendFileSync,
  watch,
  type FSWatcher,
} from "fs";
import { join, extname } from "path";
import { availableParallelism, cpus } from "os";
import {
  handleClaim,
  handleClaimRelease,
  releaseStaleClaims,
} from "./services/claims.js";
import {
  checkRemoteDaemonHealth,
  discoverGitRepoRoot,
  fetchGithubIssueSummary,
  readWorktreeChangedFiles,
  readWorktreeDiff,
  scaleRemoteDaemon,
  signalPid,
  startLocalDaemon,
  stopLocalDaemon,
  triggerDaemonPatrol,
  validateMachineFields,
} from "./services/subprocess-guards.js";
import {
  lookupConstantTime,
  OAUTH_STATE_COOKIE,
  OAuthStateStore,
  oauthStateFromCookie,
  sanitizeJoinTokenMetadata,
  verifyWorkerCredential,
  type WorkerCredentialRecord,
} from "./services/auth-flow.js";
import {
  handleJoinRoutes,
  joinCommand,
  teamJoinCommand,
  validateDashboardUrl,
} from "./routes/join.js";
import { handleAlertsAndPredictionsRoute } from "./routes/alerts.js";
import { handleAnalyticsMetricsRoute } from "./routes/analytics.js";
import { handleFrontierRoute } from "./routes/frontier.js";
import { handleGatesAndDaemonRoute } from "./routes/gates.js";
import { handleInterventionsAndDaemonRoute } from "./routes/interventions.js";
import { handleLogsAndInspectRoute } from "./routes/logs.js";
import { handleMachinesAndTokensRoute } from "./routes/machines.js";
import { handleMemoryAndPatrolRoute } from "./routes/memory.js";
import { handleNotificationsAndRbacRoute } from "./routes/notifications.js";
import { handleQualityRoute } from "./routes/quality.js";
import { handleTeamRoute } from "./routes/team.js";
import { handleTelemetryRoute } from "./routes/telemetry.js";
import {
  renderAccessDeniedHTML,
  renderLoginPageHTML,
  renderLogoutConfirmHTML,
} from "./services/auth-pages.js";
import { computeDoraGrades } from "./services/dora-grades.js";
import { buildEnrichedMachineHealth } from "./services/machine-health.js";
import {
  computeActivityFeed,
  computeMetricsHistory,
  computeTimeline,
} from "./services/telemetry-views.js";
import {
  handleGitHubAuthCallback,
  handleGitHubPatLogin,
  type GitHubAuthDeps,
} from "./routes/github-auth.js";
import type { JoinTokenRecord } from "./routes/join.js";
import {
  guardRequest,
  isExposed,
  isFleetRoute,
  isLoopbackRequest,
  loadGuardConfig,
  presentedToken,
  readFleetToken,
  sessionCookieAttributes,
  startupProblem,
  tokenMatches,
  withCors,
  wsOriginAllowed,
} from "./services/request-guard.js";
import {
  authorizeRequest,
  normalizeRole,
  resolveRole,
} from "./services/route-authz.js";
import {
  durationText,
  runActions,
  runBulkIntervention,
  runEmergencyBrake,
  treeOk,
  type RunAction,
} from "./services/run-interventions.js";
import {
  htmlSecurityHeaders,
  inlinePageHeaders,
  withSecurityHeaders,
} from "./services/security-headers.js";
import {
  evaluateBreakerSnapshot, isPidAlive, mergeChronologicalEvents,
  readDurabilityEvents, readProofArtifacts, resolveArtifactContent,
  type BreakerSnapshot, type ProofReceiptArtifact,
} from "./services/durability-reader.js";
import {
  buildCapacityResponse, buildCostBreakdownResponse, buildDoraTrendResponse,
  buildStagePerfResponse, computeFactoryEconomics, enrichQueueItem,
  normalizeBudgetView, validateWebhookUrl, type FactoryEconomics,
} from "./services/metrics-transforms.js";
import { buildCostSummary, sumIssueCosts } from "./services/cost-summary.js";
import {
  extractDaemonFleetSlice, extractEventFleetSlice, readAgentsFromSources,
  readDaemonStateFromSources, readLogIterationsFromFile,
  type AgentInfo, type LogIterations,
} from "./services/fleet-readers.js";
import {
  createLogSseResponse, readPipelineDetail, type PipelineDetail,
} from "./services/pipeline-detail.js";
import { Database } from "bun:sqlite";

// ─── Config ──────────────────────────────────────────────────────────
const PORT = parseInt(
  process.argv[2] || process.env.SHIPWRIGHT_DASHBOARD_PORT || "8767",
);
// Loopback by default: the API can pause/stop jobs and edit the machine registry.
// Set SW_DASHBOARD_HOST=0.0.0.0 (or `shipwright dashboard --host 0.0.0.0`) for server/fleet mode.
const HOST = process.env.SW_DASHBOARD_HOST || "127.0.0.1";
const HOME = process.env.HOME || "";
const EVENTS_FILE = join(HOME, ".shipwright", "events.jsonl");
const DAEMON_STATE = join(HOME, ".shipwright", "daemon-state.json");
const LOGS_DIR = join(HOME, ".shipwright", "logs");
const HEARTBEAT_DIR = join(HOME, ".shipwright", "heartbeats");
const MACHINES_FILE = join(HOME, ".shipwright", "machines.json");
const COSTS_FILE = join(HOME, ".shipwright", "costs.json");
const BUDGET_FILE = join(HOME, ".shipwright", "budget.json");
const MEMORY_DIR = join(HOME, ".shipwright", "memory");
const PUBLIC_DIR = join(import.meta.dir, "public");
const WS_PUSH_INTERVAL_MS = 2000;

// ─── Auth Config ────────────────────────────────────────────────────
// Mode 1: Full OAuth — set GITHUB_CLIENT_ID + GITHUB_CLIENT_SECRET + DASHBOARD_REPO
const GITHUB_CLIENT_ID = process.env.GITHUB_CLIENT_ID || "";
const GITHUB_CLIENT_SECRET = process.env.GITHUB_CLIENT_SECRET || "";
// Mode 2: PAT-based — set GITHUB_PAT + DASHBOARD_REPO (simpler, single-admin)
const GITHUB_PAT = process.env.GITHUB_PAT || "";
const DASHBOARD_REPO = process.env.DASHBOARD_REPO || ""; // "owner/repo"
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomUUID();
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const ALLOWED_PERMISSIONS = ["admin", "write"];

// ─── WebSocket Security ──────────────────────────────────────────────
const MAX_WS_CLIENTS = 50;
const WS_CONNECTION_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes

// ─── SQLite Database (optional) ──────────────────────────────────────
const DB_FILE = join(HOME, ".shipwright", "shipwright.db");
let db: Database | null = null;

function getDb(): Database | null {
  if (db) return db;
  try {
    if (!existsSync(DB_FILE)) return null;
    db = new Database(DB_FILE, { readonly: true });
    db.exec("PRAGMA journal_mode=WAL;");
    return db;
  } catch {
    return null;
  }
}

function dbQueryEventsByIdGreaterThan(
  afterId: number,
  limit = 100,
): Array<Record<string, unknown>> {
  const conn = getDb();
  if (!conn) return [];
  try {
    return conn
      .query(`SELECT * FROM events WHERE id > ? ORDER BY id ASC LIMIT ?`)
      .all(afterId, limit) as Array<Record<string, unknown>>;
  } catch {
    return [];
  }
}

function dbQueryEvents(since?: number, limit = 200): DaemonEvent[] {
  const conn = getDb();
  if (!conn) return [];
  try {
    const cutoff = since || 0;
    const rows = conn
      .query(
        `SELECT ts, ts_epoch, type, job_id, stage, status, duration_secs, metadata
         FROM events WHERE ts_epoch >= ? ORDER BY ts_epoch DESC LIMIT ?`,
      )
      .all(cutoff, limit) as Array<Record<string, unknown>>;
    return rows.reverse().map((r) => {
      const base: DaemonEvent = {
        ts: r.ts as string,
        ts_epoch: r.ts_epoch as number,
        type: r.type as string,
      };
      if (r.job_id)
        base.issue = parseInt(String(r.job_id).replace(/\D/g, "")) || undefined;
      if (r.stage) base.stage = r.stage as string;
      if (r.duration_secs) base.duration_s = r.duration_secs as number;
      if (r.status) base.result = r.status as string;
      if (r.metadata) {
        try {
          Object.assign(base, JSON.parse(r.metadata as string));
        } catch {
          /* ignore malformed metadata */
        }
      }
      return base;
    });
  } catch {
    return [];
  }
}

function dbQueryJobs(status?: string): Array<Record<string, unknown>> {
  const conn = getDb();
  if (!conn) return [];
  try {
    if (status) {
      return conn
        .query(
          "SELECT * FROM daemon_state WHERE status = ? ORDER BY started_at DESC",
        )
        .all(status) as Array<Record<string, unknown>>;
    }
    return conn
      .query("SELECT * FROM daemon_state ORDER BY started_at DESC LIMIT 50")
      .all() as Array<Record<string, unknown>>;
  } catch {
    return [];
  }
}

function dbQueryCostsToday(): { total: number; count: number } {
  const conn = getDb();
  if (!conn) return { total: 0, count: 0 };
  try {
    const todayStart = new Date();
    todayStart.setUTCHours(0, 0, 0, 0);
    const epoch = Math.floor(todayStart.getTime() / 1000);
    const row = conn
      .query(
        "SELECT COALESCE(SUM(cost_usd), 0) as total, COUNT(*) as count FROM cost_entries WHERE ts_epoch >= ?",
      )
      .get(epoch) as { total: number; count: number } | null;
    return row || { total: 0, count: 0 };
  } catch {
    return { total: 0, count: 0 };
  }
}

function dbQueryHeartbeats(): Array<Record<string, unknown>> {
  const conn = getDb();
  if (!conn) return [];
  try {
    return conn
      .query("SELECT * FROM heartbeats ORDER BY updated_at DESC")
      .all() as Array<Record<string, unknown>>;
  } catch {
    return [];
  }
}

// ─── ANSI helpers ────────────────────────────────────────────────────
const CYAN = "\x1b[38;2;0;212;255m";
const GREEN = "\x1b[38;2;74;222;128m";
const BOLD = "\x1b[1m";
const DIM = "\x1b[2m";
const ULINE = "\x1b[4m";
const RESET = "\x1b[0m";

// ─── Types ───────────────────────────────────────────────────────────
interface DaemonEvent {
  ts: string;
  ts_epoch?: number;
  type: string;
  issue?: number;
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

interface Pipeline {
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

interface QueueItem {
  issue: number;
  title: string;
  score: number;
}

interface DoraMetric {
  value: number;
  unit: string;
  grade: "Elite" | "High" | "Medium" | "Low" | "N/A";
}

interface DoraGrades {
  deploy_freq: DoraMetric;
  lead_time: DoraMetric;
  cfr: DoraMetric;
  mttr: DoraMetric;
  rework_rate?: DoraMetric;
}

interface ConnectedDeveloper {
  developer_id: string;
  machine_name: string;
  hostname: string;
  platform: string;
  last_heartbeat: number;
  daemon_running: boolean;
  daemon_pid: number | null;
  active_jobs: Array<{ issue: number; title: string; stage: string }>;
  queued: number[];
  events_since: number;
}

interface TeamState {
  developers: Array<ConnectedDeveloper & { _presence?: string }>;
  total_online: number;
  total_active_pipelines: number;
  total_queued: number;
}

interface FleetState {
  timestamp: string;
  daemon: { running: boolean; paused?: boolean; pid: number | null; uptime_s: number; maxParallel: number; pollInterval: number };
  pipelines: Pipeline[];
  queue: QueueItem[];
  events: DaemonEvent[];
  scale: { from?: number; to?: number; maxByCpu?: number; maxByMem?: number; maxByBudget?: number; cpuCores?: number; availMemGb?: number };
  metrics: { cpuCores: number; completed: number; failed: number };
  agents: AgentInfo[];
  machines: MachineInfo[];
  cost: CostInfo;
  dora: DoraGrades;
  breaker?: BreakerSnapshot;
  economics?: FactoryEconomics;
  team?: TeamState;
}

interface HealthResponse {
  status: "ok";
  uptime_s: number;
  connections: number;
}

interface Session {
  githubUser: string;
  accessToken: string;
  avatarUrl: string;
  isAdmin: boolean;
  role: "viewer" | "operator" | "admin";
  expiresAt: number;
}

// ─── Session Store ──────────────────────────────────────────────────
const sessions = new Map<string, Session>();

function createSession(data: Omit<Session, "expiresAt">): string {
  const sessionId = crypto.randomUUID();
  sessions.set(sessionId, {
    ...data,
    expiresAt: Date.now() + SESSION_TTL_MS,
  });
  saveSessions();
  return sessionId;
}

function getSession(req: Request): Session | null {
  const cookie = req.headers.get("cookie");
  if (!cookie) return null;

  const match = cookie.match(/fleet_session=([^;]+)/);
  if (!match) return null;

  const sessionId = match[1];
  const session = sessions.get(sessionId);
  if (!session) return null;

  if (Date.now() > session.expiresAt) {
    sessions.delete(sessionId);
    saveSessions();
    return null;
  }

  return session;
}

function getSessionFromCookie(cookie: string | null): Session | null {
  if (!cookie) return null;
  const match = cookie.match(/fleet_session=([^;]+)/);
  if (!match) return null;
  const session = sessions.get(match[1]);
  if (!session || Date.now() > session.expiresAt) return null;
  return session;
}

function sessionCookie(sessionId: string): string {
  return `fleet_session=${sessionId}; ${sessionCookieAttributes(GUARD)}; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`;
}

// The Host header is client-controlled: trusted only when the dashboard is not exposed (see
// isExposed), and then only for exact loopback names.
function isLocalConnection(req: Request): boolean {
  return !isExposed(GUARD) && isLoopbackRequest(req);
}

function clearSessionCookie(): string {
  return `fleet_session=; ${sessionCookieAttributes(GUARD)}; Max-Age=0`;
}

// ─── File-backed Sessions ───────────────────────────────────────────
const SESSIONS_FILE = join(HOME, ".shipwright", "sessions.json");

function loadSessions(): void {
  try {
    if (existsSync(SESSIONS_FILE)) {
      const data = JSON.parse(readFileSync(SESSIONS_FILE, "utf-8"));
      const now = Date.now();
      if (data && typeof data === "object") {
        for (const [id, sess] of Object.entries(data)) {
          const s = sess as Session;
          if (s.expiresAt > now) {
            sessions.set(id, s);
          }
        }
      }
    }
  } catch {
    /* start fresh */
  }
}

function saveSessions(): void {
  const dir = join(HOME, ".shipwright");
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const obj: Record<string, Session> = {};
  for (const [id, sess] of sessions) {
    obj[id] = sess;
  }
  const tmp = SESSIONS_FILE + ".tmp";
  writeFileSync(tmp, JSON.stringify(obj, null, 2));
  renameSync(tmp, SESSIONS_FILE);
}

// ─── Developer Registry ─────────────────────────────────────────────
const DEVELOPER_REGISTRY_FILE = join(
  HOME,
  ".shipwright",
  "developer-registry.json",
);
const TEAM_EVENTS_FILE = join(HOME, ".shipwright", "team-events.jsonl");
const developerRegistry = new Map<string, ConnectedDeveloper>();

function loadDeveloperRegistry(): void {
  try {
    if (existsSync(DEVELOPER_REGISTRY_FILE)) {
      const data = JSON.parse(readFileSync(DEVELOPER_REGISTRY_FILE, "utf-8"));
      if (Array.isArray(data)) {
        for (const dev of data) {
          const key = `${dev.developer_id}@${dev.machine_name}`;
          developerRegistry.set(key, dev);
        }
      }
    }
  } catch {
    /* start fresh */
  }
}

function saveDeveloperRegistry(): void {
  const dir = join(HOME, ".shipwright");
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const data = JSON.stringify(Array.from(developerRegistry.values()), null, 2);
  const tmp = DEVELOPER_REGISTRY_FILE + ".tmp";
  writeFileSync(tmp, data);
  renameSync(tmp, DEVELOPER_REGISTRY_FILE);
}

function getPresenceStatus(
  lastHeartbeat: number,
): "online" | "idle" | "offline" {
  const age = Date.now() - lastHeartbeat;
  if (age < 30_000) return "online";
  if (age < 120_000) return "idle";
  return "offline";
}

function getTeamState(): TeamState {
  const developers = Array.from(developerRegistry.values()).filter(
    (d) => Date.now() - d.last_heartbeat < 86_400_000,
  ); // exclude >24h offline
  const online = developers.filter(
    (d) => getPresenceStatus(d.last_heartbeat) === "online",
  );
  return {
    developers: developers.map((d) => ({
      ...d,
      _presence: getPresenceStatus(d.last_heartbeat),
    })),
    total_online: online.length,
    total_active_pipelines: developers.reduce(
      (sum, d) => sum + d.active_jobs.length,
      0,
    ),
    total_queued: developers.reduce((sum, d) => sum + d.queued.length, 0),
  };
}

// Invite tokens (file-backed, separate from join-tokens)
const INVITE_TOKENS_FILE = join(HOME, ".shipwright", "invite-tokens.json");
const inviteTokens = new Map<
  string,
  { token: string; created_at: string; expires_at: string }
>();

function loadInviteTokens(): void {
  try {
    if (existsSync(INVITE_TOKENS_FILE)) {
      const data = JSON.parse(readFileSync(INVITE_TOKENS_FILE, "utf-8"));
      if (Array.isArray(data)) {
        const now = Date.now();
        for (const t of data) {
          // Skip expired tokens on load
          if (new Date(t.expires_at).getTime() > now) {
            inviteTokens.set(t.token, t);
          }
        }
      }
    }
  } catch {
    /* start fresh */
  }
}

function saveInviteTokens(): void {
  const dir = join(HOME, ".shipwright");
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const data = JSON.stringify(Array.from(inviteTokens.values()), null, 2);
  const tmp = INVITE_TOKENS_FILE + ".tmp";
  writeFileSync(tmp, data, { mode: 0o600 });
  renameSync(tmp, INVITE_TOKENS_FILE);
}

// ─── Auth check ─────────────────────────────────────────────────────
type AuthMode = "oauth" | "pat" | "none";

function getAuthMode(): AuthMode {
  if (GITHUB_CLIENT_ID && GITHUB_CLIENT_SECRET && DASHBOARD_REPO)
    return "oauth";
  if (GITHUB_PAT && DASHBOARD_REPO) return "pat";
  return "none";
}

function isAuthEnabled(): boolean {
  return getAuthMode() !== "none";
}

// ─── Login & Access Denied Pages (delegated to services/auth-pages.ts) ────
function loginPageHTML(error?: string): string {
  return renderLoginPageHTML(getAuthMode(), error);
}

function accessDeniedHTML(repo: string): string {
  return renderAccessDeniedHTML(repo);
}

// ─── Notification / Webhook System ──────────────────────────────────
const NOTIFICATIONS_CONFIG_FILE = join(
  HOME,
  ".shipwright",
  "notifications.json",
);

interface NotificationConfig {
  enabled: boolean;
  webhooks: Array<{
    url: string;
    label: string;
    events: string[]; // "pipeline.completed", "pipeline.failed", "alert", "all"
    created_at: string;
  }>;
}

function loadNotificationConfig(): NotificationConfig {
  try {
    if (existsSync(NOTIFICATIONS_CONFIG_FILE)) {
      return JSON.parse(
        readFileOr(
          NOTIFICATIONS_CONFIG_FILE,
          '{"enabled":false,"webhooks":[]}',
        ),
      );
    }
  } catch {}
  return { enabled: false, webhooks: [] };
}

function saveNotificationConfig(config: NotificationConfig): void {
  try {
    const dir = join(HOME, ".shipwright");
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const tmp = NOTIFICATIONS_CONFIG_FILE + ".tmp";
    writeFileSync(tmp, JSON.stringify(config, null, 2));
    renameSync(tmp, NOTIFICATIONS_CONFIG_FILE);
  } catch {}
}

let lastNotifiedEvents = new Set<string>();

async function sendNotifications(
  eventType: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const config = loadNotificationConfig();
  if (!config.enabled || config.webhooks.length === 0) return;

  // Deduplicate: create a key from event type + issue + timestamp
  const eventKey = `${eventType}:${payload.issue || ""}:${payload.ts || ""}`;
  if (lastNotifiedEvents.has(eventKey)) return;
  lastNotifiedEvents.add(eventKey);
  // Trim to prevent memory leak
  if (lastNotifiedEvents.size > 500) {
    const arr = Array.from(lastNotifiedEvents);
    lastNotifiedEvents = new Set(arr.slice(-250));
  }

  for (const webhook of config.webhooks) {
    if (webhook.events.includes("all") || webhook.events.includes(eventType)) {
      try {
        await fetch(webhook.url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            event: eventType,
            timestamp: new Date().toISOString(),
            ...payload,
          }),
        });
      } catch {}
    }
  }
}

// Hook into event processing to detect new completions/failures
let lastEventCount = 0;
function checkAndNotifyNewEvents(): void {
  const events = readEvents();
  if (events.length <= lastEventCount) {
    lastEventCount = events.length;
    return;
  }
  const newEvents = events.slice(lastEventCount);
  lastEventCount = events.length;

  for (const evt of newEvents) {
    const e = evt as Record<string, unknown>;
    const type = String(e.type || "");
    if (type === "pipeline.completed") {
      const result =
        e.result === "failure" ? "pipeline.failed" : "pipeline.completed";
      sendNotifications(result, {
        issue: e.issue,
        result: e.result,
        duration_s: e.duration_s,
        ts: e.ts,
      });
    }
    if (type.includes("failed") && !type.includes("pipeline")) {
      sendNotifications("stage.failed", {
        issue: e.issue,
        stage: e.stage,
        ts: e.ts,
      });
    }
  }
}

// ─── RBAC (Role-Based Access Control) ───────────────────────────────
const RBAC_CONFIG_FILE = join(HOME, ".shipwright", "rbac.json");

interface RBACConfig {
  default_role: "viewer" | "operator" | "admin";
  users: Record<string, "viewer" | "operator" | "admin">;
}

// Missing, unreadable or invalid rbac.json means no config: roles fall back to viewer
// (resolveRole in services/route-authz.ts).
function loadRBACConfig(): RBACConfig | null {
  try {
    if (existsSync(RBAC_CONFIG_FILE)) {
      const parsed = JSON.parse(readFileOr(RBAC_CONFIG_FILE, "null"));
      if (parsed && typeof parsed === "object") return parsed as RBACConfig;
    }
  } catch {}
  return null;
}

function saveRBACConfig(config: RBACConfig): void {
  try {
    const dir = join(HOME, ".shipwright");
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const tmp = RBAC_CONFIG_FILE + ".tmp";
    writeFileSync(tmp, JSON.stringify(config, null, 2));
    renameSync(tmp, RBAC_CONFIG_FILE);
  } catch {}
}

// rbac.json is operator-edited: an unknown role string resolves to viewer, never to admin.
function resolveUserRole(
  username: string,
  repoPermission: string | null,
): "viewer" | "operator" | "admin" {
  return resolveRole(loadRBACConfig(), username, repoPermission);
}

// Role permissions and the per-route check live in services/route-authz.ts (#8720).

// ─── Audit Log ──────────────────────────────────────────────────────
const AUDIT_LOG_FILE = join(HOME, ".shipwright", "audit-log.jsonl");

function appendAuditLog(
  action: string,
  details: Record<string, unknown>,
): void {
  try {
    const dir = join(HOME, ".shipwright");
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const entry = JSON.stringify({
      ts: new Date().toISOString(),
      ts_epoch: Math.floor(Date.now() / 1000),
      ...details,
      action,
    });
    appendFileSync(AUDIT_LOG_FILE, entry + "\n");
  } catch {}
}

// ─── WebSocket client tracking ───────────────────────────────────────
const wsClients = new Set<import("bun").ServerWebSocket<unknown>>();
const eventClients = new Set<import("bun").ServerWebSocket<unknown>>();
let lastBroadcastEventId = 0;
const startTime = Date.now();

const WS_OPEN = 1;

/** Sends only to an open socket; a socket that is closing or throws leaves `clients`. */
function safeSend(
  ws: import("bun").ServerWebSocket<unknown>,
  payload: string,
  clients: Set<import("bun").ServerWebSocket<unknown>>,
): void {
  if (ws.readyState !== WS_OPEN) {
    clients.delete(ws);
    return;
  }
  try {
    ws.send(payload);
  } catch {
    clients.delete(ws);
  }
}

function broadcastToClients(data: FleetState): void {
  const payload = JSON.stringify(data);
  for (const ws of [...wsClients]) safeSend(ws, payload, wsClients);
}

function broadcastNewEvents(): void {
  if (eventClients.size === 0) return;
  const db = getDb();
  if (!db) return;
  try {
    const newEvents = dbQueryEventsByIdGreaterThan(lastBroadcastEventId, 100);
    if (newEvents.length > 0) {
      const eventMsg = JSON.stringify({ type: "events", data: newEvents });
      for (const ws of [...eventClients]) safeSend(ws, eventMsg, eventClients);
      const lastRow = newEvents[newEvents.length - 1];
      const lastId = (lastRow?.id as number) | 0;
      if (lastId > 0) lastBroadcastEventId = lastId;
    }
  } catch {
    /* non-fatal */
  }
}

// ─── Data Collection ─────────────────────────────────────────────────
function readEvents(limit = 1000): DaemonEvent[] {
  let legacy = dbQueryEvents(0, limit);
  if (legacy.length === 0 && existsSync(EVENTS_FILE)) {
    try {
      const content = readFileSync(EVENTS_FILE, "utf-8").trim();
      if (content) {
        const lines = content.split("\n").slice(-limit);
        legacy = lines
          .filter((l) => l.trim())
          .map((l) => { try { return JSON.parse(l); } catch { return null; } })
          .filter(Boolean) as DaemonEvent[];
      }
    } catch { /* ignore */ }
  }
  const durable = readDurabilityEvents(0, limit);
  return durable.length > 0 ? mergeChronologicalEvents(legacy, durable, limit) : legacy;
}

function readDaemonState(): Record<string, unknown> | null {
  return readDaemonStateFromSources({
    queryDbRows: () => {
      const conn = getDb();
      if (!conn) return null;
      return {
        active: dbQueryJobs("active") as Array<Record<string, unknown>>,
        completed: conn
          .query("SELECT * FROM daemon_state WHERE status IN ('completed', 'failed') ORDER BY completed_at DESC LIMIT 20")
          .all() as Array<Record<string, unknown>>,
      };
    },
    stateFile: DAEMON_STATE,
  });
}

// Counted once, without a subprocess: getFleetState() runs inside the WebSocket open handler,
// and on Bun 1.2.19 a synchronous spawn there segfaults the server when the client drops.
const CPU_CORES = (() => {
  try {
    return availableParallelism();
  } catch {
    return cpus().length || 8;
  }
})();

function getCpuCores(): number {
  return CPU_CORES;
}

function readLogIterations(issue: number): LogIterations {
  return readLogIterationsFromFile(LOGS_DIR, issue);
}

function getFleetState(): FleetState {
  const events = readEvents();
  const now = Math.floor(Date.now() / 1000);
  const costInfo = getCostInfo();
  const breaker = evaluateBreakerSnapshot(events);
  const economics = computeFactoryEconomics(events, costInfo.today_spent);
  const daemonSlice = extractDaemonFleetSlice({
    daemonState: readDaemonState(),
    now,
    isPidAlive,
    readLogIterations,
  });
  const eventSlice = extractEventFleetSlice(
    events,
    daemonSlice.pipelines,
    sumIssueCosts(events, COSTS_FILE),
  );
  const state: FleetState = {
    timestamp: new Date().toISOString(),
    daemon: { ...daemonSlice.daemon, paused: breaker.paused },
    pipelines: daemonSlice.pipelines,
    queue: daemonSlice.queue,
    events: events.slice(-25),
    scale: eventSlice.scale,
    metrics: { cpuCores: getCpuCores(), completed: eventSlice.completed, failed: eventSlice.failed },
    agents: getAgents(),
    machines: getMachines(),
    cost: costInfo,
    dora: calculateDoraGrades(events, 7),
    breaker,
    economics,
  };
  if (developerRegistry.size > 0) state.team = getTeamState();
  return state;
}

// ─── Worktree Discovery ──────────────────────────────────────────────
function findWorktreeBase(issue: number): string | null {
  const daemonState = readDaemonState();
  if (!daemonState) return null;

  // Check active jobs for worktree path + repo
  const activeJobs =
    (daemonState.active_jobs as Array<Record<string, unknown>>) || [];
  for (const job of activeJobs) {
    if ((job.issue as number) === issue) {
      const worktree = (job.worktree as string) || "";
      const repo = (job.repo as string) || "";
      if (worktree) {
        // If repo is set, combine; otherwise try common locations
        if (repo) return join(repo, worktree);
        return resolveWorktreePath(worktree);
      }
    }
  }

  // Not in active jobs — try the default worktree naming convention
  return resolveWorktreePath(`.worktrees/daemon-issue-${issue}`);
}

function resolveWorktreePath(relative: string): string | null {
  // Try well-known repo locations
  const candidates: string[] = [];

  // Check env vars for repo location
  const repoEnv = process.env.SHIPWRIGHT_REPO || process.env.VOICEAI_REPO;
  if (repoEnv) {
    candidates.push(join(repoEnv, relative));
  }

  // Scan daemon state for any repo paths from completed or active jobs
  const daemonState = readDaemonState();
  if (daemonState) {
    const activeJobs =
      (daemonState.active_jobs as Array<Record<string, unknown>>) || [];
    for (const job of activeJobs) {
      const repo = (job.repo as string) || "";
      if (repo) candidates.push(join(repo, relative));
    }
  }

  // Try discovering repo root via git
  const gitRoot = discoverGitRepoRoot();
  if (gitRoot) candidates.push(join(gitRoot, relative));

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function readFileOr(filePath: string, fallback: string): string {
  try {
    if (existsSync(filePath)) return readFileSync(filePath, "utf-8");
  } catch {
    // ignore
  }
  return fallback;
}

// ─── Pipeline Detail (delegated to services/pipeline-detail.ts) ──────
function getPipelineDetail(issue: number): PipelineDetail {
  return readPipelineDetail({
    issue,
    events: readEvents(),
    daemonState: readDaemonState(),
    worktreeBase: findWorktreeBase(issue),
    readProofArtifacts,
  });
}

// ─── Historical Metrics ──────────────────────────────────────────────
interface MetricsHistory {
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

function getMetricsHistory(doraPeriodDays: number = 7): MetricsHistory {
  return computeMetricsHistory(readEvents(), doraPeriodDays, getCostInfo().today_spent);
}

// ─── DORA Grades (delegated to services/dora-grades.ts) ──────────────────────
function calculateDoraGrades(events: DaemonEvent[], periodDays: number): DoraGrades {
  return computeDoraGrades(events, periodDays);
}

// ─── Agent Heartbeats (delegated to services/fleet-readers.ts) ──────
function getAgents(): AgentInfo[] {
  return readAgentsFromSources({
    daemonState: readDaemonState(),
    queryDbHeartbeats: () => (getDb() ? dbQueryHeartbeats() : null),
    heartbeatDir: HEARTBEAT_DIR,
  });
}

// ─── Timeline ──────────────────────────────────────────────────────
interface TimelineEntry {
  issue: number;
  title: string;
  segments: Array<{
    stage: string;
    start: string;
    end: string | null;
    status: "complete" | "running" | "failed";
  }>;
}

function getTimeline(rangeHours: number): TimelineEntry[] {
  return computeTimeline(readEvents(), readDaemonState(), rangeHours);
}

// ─── Machines ──────────────────────────────────────────────────────
interface MachineInfo {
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

interface MachinesFileData {
  machines: Array<Record<string, unknown>>;
}

const JOIN_TOKENS_FILE = join(HOME, ".shipwright", "join-tokens.json");
const WORKER_CREDENTIALS_FILE = join(
  HOME,
  ".shipwright",
  "worker-credentials.json",
);

function readJoinTokensFile(): JoinTokenRecord[] {
  try {
    if (existsSync(JOIN_TOKENS_FILE)) {
      return JSON.parse(readFileSync(JOIN_TOKENS_FILE, "utf-8"));
    }
  } catch {
    /* unreadable file: no tokens */
  }
  return [];
}

function writeJoinTokensFile(tokens: JoinTokenRecord[]): void {
  const dir = join(HOME, ".shipwright");
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const tokensTmp = JOIN_TOKENS_FILE + ".tmp";
  writeFileSync(tokensTmp, JSON.stringify(tokens, null, 2), {
    encoding: "utf-8",
    mode: 0o600,
  });
  renameSync(tokensTmp, JOIN_TOKENS_FILE);
}

function readWorkerCredentialsFile(): WorkerCredentialRecord[] {
  try {
    if (existsSync(WORKER_CREDENTIALS_FILE)) {
      const parsed = JSON.parse(readFileSync(WORKER_CREDENTIALS_FILE, "utf-8"));
      return Array.isArray(parsed) ? parsed : [];
    }
  } catch {
    /* unreadable file: no worker credentials */
  }
  return [];
}

function appendWorkerCredential(record: WorkerCredentialRecord): void {
  const dir = join(HOME, ".shipwright");
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const records = readWorkerCredentialsFile();
  records.push(record);
  const tmp = WORKER_CREDENTIALS_FILE + ".tmp";
  writeFileSync(tmp, JSON.stringify(records, null, 2), {
    encoding: "utf-8",
    mode: 0o600,
  });
  renameSync(tmp, WORKER_CREDENTIALS_FILE);
}
const MACHINE_HEALTH_FILE = join(HOME, ".shipwright", "machine-health.json");

function readMachinesFile(): MachinesFileData {
  const raw = readFileOr(MACHINES_FILE, '{"machines":[]}');
  try {
    const data = JSON.parse(raw);
    return { machines: data.machines || [] };
  } catch {
    return { machines: [] };
  }
}

function writeMachinesFile(data: MachinesFileData): void {
  const dir = join(HOME, ".shipwright");
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const tmp = MACHINES_FILE + ".tmp";
  writeFileSync(tmp, JSON.stringify(data, null, 2), "utf-8");
  renameSync(tmp, MACHINES_FILE);
}

function enrichMachineHealth(
  machine: Record<string, unknown>,
  agents: AgentInfo[],
): MachineInfo {
  return buildEnrichedMachineHealth(machine, agents, MACHINE_HEALTH_FILE);
}

function getMachines(): MachineInfo[] {
  const data = readMachinesFile();
  if (data.machines.length === 0) return [];
  const agents = getAgents();
  return data.machines.map((m) => enrichMachineHealth(m, agents));
}

// ─── Cost Data ─────────────────────────────────────────────────────
interface CostInfo {
  total_spent?: number;
  today_spent: number;
  daily_budget: number;
  pct_used: number;
}

function dbQueryBudget(): { dailyBudget: number } {
  const conn = getDb();
  if (!conn) return { dailyBudget: 0 };
  try {
    const row = conn
      .query("SELECT daily_budget_usd, enabled FROM budgets WHERE id = 1")
      .get() as { daily_budget_usd: number; enabled: number } | null;
    if (!row || row.enabled !== 1) return { dailyBudget: 0 };
    return { dailyBudget: row.daily_budget_usd || 0 };
  } catch {
    return { dailyBudget: 0 };
  }
}

function getCostInfo(): CostInfo {
  let dbToday: { total: number; count: number } | null = null;
  let dbTotal: number | null = null;
  let dbDailyBudget: number | null = null;
  try {
    const conn = getDb();
    if (conn) {
      dbToday = dbQueryCostsToday();
      const row = conn
        .query("SELECT COALESCE(SUM(cost_usd), 0) as total FROM cost_entries")
        .get() as { total: number } | null;
      dbTotal = row?.total ?? 0;
      dbDailyBudget = dbQueryBudget().dailyBudget;
    }
  } catch {
    /* fall through to file */
  }
  return buildCostSummary({
    costsFile: COSTS_FILE,
    budgetFile: BUDGET_FILE,
    dbToday,
    dbTotal,
    dbDailyBudget,
    events: readEvents(500),
  });
}

// ─── Plan Content ────────────────────────────────────────────────────
function getPlanContent(issue: number): { content: string } {
  const worktreeBase = findWorktreeBase(issue);
  if (!worktreeBase) return { content: "" };
  const planPath = join(
    worktreeBase,
    ".claude",
    "pipeline-artifacts",
    "plan.md",
  );
  return { content: readFileOr(planPath, "") };
}

// ─── Activity Feed ───────────────────────────────────────────────────
interface ActivityEvent extends DaemonEvent {
  issueTitle?: string;
}

interface ActivityFeed {
  events: ActivityEvent[];
  total: number;
  hasMore: boolean;
}

function getActivityFeed(
  limit: number,
  offset: number,
  typeFilter: string,
  issueFilter: string,
): ActivityFeed {
  return computeActivityFeed(readEvents(), readDaemonState(), limit, offset, typeFilter, issueFilter);
}

// ─── Linear Integration Status ───────────────────────────────────────
interface LinearStatus {
  configured: boolean;
  configSource: string;
  workspace?: string;
  team_id?: string;
  github_connected: boolean;
  linkedIssues: Record<string, unknown>;
}

function getLinearStatus(): LinearStatus {
  const hasEnvKey = !!process.env.LINEAR_API_KEY;
  const configPath = join(HOME, ".shipwright", "tracker-config.json");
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
  const ghConnected = Boolean(GITHUB_PAT || DASHBOARD_REPO || existsSync(join(HOME, ".config", "gh", "hosts.yml")));
  return {
    configured: hasEnvKey || hasConfigFile,
    configSource: hasEnvKey ? "env" : hasConfigFile ? "file" : "none",
    workspace,
    team_id: teamId,
    github_connected: ghConnected,
    linkedIssues,
  };
}

// ─── GitHub CLI Cache ────────────────────────────────────────────────
const ghCache = new Map<string, { data: unknown; ts: number }>();
const GH_CACHE_TTL_MS = 30_000;

function ghCached<T>(key: string, fn: () => T): T {
  const now = Date.now();
  const cached = ghCache.get(key);
  if (cached && now - cached.ts < GH_CACHE_TTL_MS) return cached.data as T;
  // Evict expired entries to prevent unbounded memory growth
  if (ghCache.size > 50) {
    for (const [k, v] of ghCache) {
      if (now - v.ts > GH_CACHE_TTL_MS) ghCache.delete(k);
    }
  }
  const data = fn();
  ghCache.set(key, { data, ts: now });
  return data;
}

// ─── Memory System Helpers ──────────────────────────────────────────
function readMemoryFiles(filename: string): unknown[] {
  if (!existsSync(MEMORY_DIR)) return [];
  const results: unknown[] = [];
  try {
    const subdirs = readdirSync(MEMORY_DIR);
    for (const sub of subdirs) {
      const filePath = join(MEMORY_DIR, sub, filename);
      if (existsSync(filePath)) {
        try {
          const content = readFileSync(filePath, "utf-8");
          const parsed = JSON.parse(content);
          if (Array.isArray(parsed)) results.push(...parsed);
          else results.push(parsed);
        } catch {
          // skip malformed files
        }
      }
    }
  } catch {
    // ignore
  }
  return results;
}

function stripAnsi(content: string): string {
  return content.replace(/\x1b\[[0-9;]*m/g, "");
}

// ─── Model Pricing (per 1M tokens) ──────────────────────────────────
const MODEL_PRICING: Record<string, { input: number; output: number }> = {
  opus: { input: 15, output: 75 },
  sonnet: { input: 3, output: 15 },
  haiku: { input: 0.25, output: 1.25 },
};

// ─── Static file serving ─────────────────────────────────────────────
const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
};

function activeJob(issue: number): Record<string, unknown> | null {
  const jobs =
    (readDaemonState()?.active_jobs as Array<Record<string, unknown>>) || [];
  return jobs.find((j) => (j.issue as number) === issue) ?? null;
}

function auditActor(req: Request): string {
  return getSession(req)?.githubUser ?? "local";
}

function serveStaticFile(pathname: string): Response | null {
  // Map / to /index.html
  const filePath =
    pathname === "/" || pathname === "/index.html"
      ? join(PUBLIC_DIR, "index.html")
      : join(PUBLIC_DIR, pathname);

  // Prevent directory traversal
  if (!filePath.startsWith(PUBLIC_DIR)) {
    return new Response("Forbidden", { status: 403 });
  }

  const file = Bun.file(filePath);
  // Bun.file doesn't throw on missing files — check existence
  if (!existsSync(filePath)) return null;

  const ext = extname(filePath);
  const contentType = MIME_TYPES[ext] || "application/octet-stream";

  return new Response(file, {
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "no-cache",
      ...(ext === ".html" ? htmlSecurityHeaders() : {}),
    },
  });
}

// ─── File watcher for events.jsonl ───────────────────────────────────
let eventsWatcher: FSWatcher | null = null;

function startEventsWatcher(): void {
  // Watch the directory containing events.jsonl (file may not exist yet)
  const watchDir = join(HOME, ".shipwright");
  if (!existsSync(watchDir)) return;

  try {
    eventsWatcher = watch(watchDir, (eventType, filename) => {
      if (filename === "events.jsonl" || filename === "daemon-state.json") {
        // Push fresh state to all connected clients immediately
        if (wsClients.size > 0) {
          broadcastToClients(getFleetState());
        }
        // Check for new events and send notifications
        if (filename === "events.jsonl") {
          checkAndNotifyNewEvents();
          broadcastNewEvents();
        }
      }
    });
  } catch {
    // Watcher may fail on some systems — fall back to interval-only
  }
}

// ─── Periodic WebSocket push ─────────────────────────────────────────
let lastPushedJson = "";

function periodicPush(): void {
  const hasStateClients = wsClients.size > 0;
  const hasEventClients = eventClients.size > 0;

  if (hasStateClients) {
    const state = getFleetState();
    const json = JSON.stringify(state);
    // Skip push if nothing changed (file watcher already pushed)
    if (json !== lastPushedJson) {
      lastPushedJson = json;
      broadcastToClients(state);
    }
  }

  if (hasEventClients) {
    broadcastNewEvents();
  }
}

// ─── GitHub OAuth helpers ───────────────────────────────────────────
async function exchangeCodeForToken(code: string): Promise<string | null> {
  try {
    const resp = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        client_id: GITHUB_CLIENT_ID,
        client_secret: GITHUB_CLIENT_SECRET,
        code,
      }),
    });
    const data = (await resp.json()) as { access_token?: string };
    return data.access_token || null;
  } catch {
    return null;
  }
}

async function getGitHubUser(
  token: string,
): Promise<{ login: string; avatar_url: string } | null> {
  try {
    const resp = await fetch("https://api.github.com/user", {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "Shipwright-Fleet-Command",
      },
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as { login: string; avatar_url: string };
    return data;
  } catch {
    return null;
  }
}

async function checkRepoPermission(
  token: string,
  username: string,
): Promise<string | null> {
  if (!DASHBOARD_REPO) return null;
  const [owner, repo] = DASHBOARD_REPO.split("/");
  if (!owner || !repo) return null;

  try {
    const resp = await fetch(
      `https://api.github.com/repos/${owner}/${repo}/collaborators/${username}/permission`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "Shipwright-Fleet-Command",
        },
      },
    );
    if (!resp.ok) return null;
    const data = (await resp.json()) as { permission?: string };
    return data.permission || null;
  } catch {
    return null;
  }
}

// ─── Auth route handlers ────────────────────────────────────────────
const oauthStates = new OAuthStateStore();

function oauthStateCookie(value: string, maxAge: number): string {
  return `${OAUTH_STATE_COOKIE}=${value}; ${sessionCookieAttributes(GUARD).replace("Path=/", "Path=/auth")}; Max-Age=${maxAge}`;
}

function handleAuthGitHub(): Response {
  // CSRF on the callback: a random state, bound to this browser by an HttpOnly cookie, single use.
  const state = oauthStates.issue(Date.now());
  const params = new URLSearchParams({
    client_id: GITHUB_CLIENT_ID,
    state,
    scope: "read:org repo",
    redirect_uri: "", // GitHub uses the registered callback URL by default
  });
  // Remove empty redirect_uri — let GitHub use the app's registered callback
  params.delete("redirect_uri");

  return new Response(null, {
    status: 302,
    headers: {
      Location: `https://github.com/login/oauth/authorize?${params.toString()}`,
      "Set-Cookie": oauthStateCookie(state, 600),
    },
  });
}

function githubAuthDeps(): GitHubAuthDeps {
  return {
    dashboardRepo: DASHBOARD_REPO,
    githubPat: GITHUB_PAT,
    allowedPermissions: ALLOWED_PERMISSIONS,
    consumeOauthState: (cookie, state, nowMs) =>
      oauthStates.consume(oauthStateFromCookie(cookie), state, nowMs),
    oauthStateCookie,
    exchangeCodeForToken,
    getGitHubUser,
    checkRepoPermission,
    createSession: (input) => createSession(input as Parameters<typeof createSession>[0]),
    resolveUserRole,
    sessionCookie,
    accessDeniedHTML,
    loginPageHTML,
    inlinePageHeaders,
  };
}

async function handleAuthCallback(url: URL, req: Request): Promise<Response> {
  return handleGitHubAuthCallback(url, req, githubAuthDeps());
}

function handleAuthLogout(req: Request): Response {
  const cookie = req.headers.get("cookie");
  if (cookie) {
    const match = cookie.match(/fleet_session=([^;]+)/);
    if (match) {
      sessions.delete(match[1]);
      saveSessions();
    }
  }
  return new Response(null, {
    status: 302,
    headers: { Location: "/login", "Set-Cookie": clearSessionCookie() },
  });
}

function logoutConfirmHTML(): string {
  return renderLogoutConfirmHTML();
}

async function handlePatLogin(req: Request): Promise<Response> {
  return handleGitHubPatLogin(req, githubAuthDeps());
}

// ─── HTTP + WebSocket server ─────────────────────────────────────────
// Access-Control-Allow-Origin is added per request by withCors(), for allowlisted origins only.
const CORS_HEADERS = {
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, X-Shipwright-Token, Authorization",
};

type WsData = { type?: string; lastEventId?: number } | undefined;

// Request guard (spec §6.2): fleet token on worker routes, JSON-only mutations, CORS allowlist,
// and auth=none only on loopback. Fail closed: a bad config refuses to start. Never log the token.
const fleetToken = readFleetToken(process.env, (p) => readFileSync(p, "utf-8"));
if (fleetToken.error !== undefined) {
  console.error(`✗ dashboard: ${fleetToken.error}`);
  process.exit(1);
}
const GUARD = loadGuardConfig(
  { ...process.env, SHIPWRIGHT_FLEET_TOKEN: fleetToken.token },
  HOST,
  PORT,
);
const guardProblem = startupProblem(GUARD, isAuthEnabled(), getAuthMode());
if (guardProblem) {
  console.error(`✗ dashboard: ${guardProblem}`);
  process.exit(1);
}

async function routeRequest(
  req: Request,
  server: Bun.Server<WsData>,
): Promise<Response | undefined> {
  const url = new URL(req.url);
  const pathname = url.pathname;

  // CORS preflight
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  // ── Public routes (no auth required) ──────────────────────────

  // Health check — always public
  if (pathname === "/api/health") {
    const health: HealthResponse = {
      status: "ok",
      uptime_s: Math.floor((Date.now() - startTime) / 1000),
      connections: wsClients.size,
    };
    return new Response(JSON.stringify(health), {
      headers: { "Content-Type": "application/json", ...CORS_HEADERS },
    });
  }

  // GET /api/ws-status — WebSocket connection status (for evidence collection)
  if (pathname === "/api/ws-status" && req.method === "GET") {
    const clients = wsClients?.size ?? 0;
    return new Response(
      JSON.stringify({
        status: "ok",
        websocket: {
          active_connections: clients,
          server_running: true,
        },
        timestamp: new Date().toISOString(),
      }),
      {
        headers: { "Content-Type": "application/json", ...CORS_HEADERS },
      },
    );
  }

  // Join and invite routes (dashboard/routes/join.ts): tokens travel in headers, never in URLs.
  const joinRoute = handleJoinRoutes(req, pathname, {
    dashboardUrl: `${url.protocol}//${url.host}`,
    loadJoinTokens: readJoinTokensFile,
    saveJoinTokens: writeJoinTokensFile,
    saveWorkerCredential: appendWorkerCredential,
    lookupInvite: (token) => {
      const hit = lookupConstantTime(inviteTokens, token);
      if (!hit) return undefined;
      const [matchedKey, entry] = hit;
      if (new Date(entry.expires_at).getTime() < Date.now()) {
        inviteTokens.delete(matchedKey);
        saveInviteTokens();
        return undefined;
      }
      return entry;
    },
  });
  if (joinRoute) return joinRoute;

  // Auth routes
  if (pathname === "/login") {
    if (!isAuthEnabled()) {
      // No auth configured — serve dashboard directly
      const staticResponse = serveStaticFile("/");
      if (staticResponse) return staticResponse;
      return new Response("Dashboard not found", { status: 404 });
    }
    return new Response(loginPageHTML(), {
      headers: inlinePageHeaders(),
    });
  }

  if (pathname === "/auth/github") {
    if (getAuthMode() !== "oauth") {
      return new Response("OAuth not configured", { status: 500 });
    }
    return handleAuthGitHub();
  }

  if (pathname === "/auth/callback") {
    if (getAuthMode() !== "oauth") {
      return new Response("OAuth not configured", { status: 500 });
    }
    return handleAuthCallback(url, req);
  }

  if (pathname === "/auth/pat-login" && req.method === "POST") {
    if (getAuthMode() !== "pat") {
      return new Response("PAT auth not configured", { status: 500 });
    }
    return handlePatLogin(req);
  }

  // Logout changes state, so it is POST-only (guardRequest checks its Origin). The UI's
  // "Sign out" links GET a page with a one-button form that POSTs here.
  if (pathname === "/auth/logout") {
    if (req.method === "POST") return handleAuthLogout(req);
    if (req.method === "GET") {
      return new Response(logoutConfirmHTML(), {
        headers: inlinePageHeaders(),
      });
    }
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { Allow: "GET, POST" },
    });
  }

  // ── WebSocket Auth gate ──────────────────────────────────────
  // A browser's foreign Origin is refused first (cross-site WebSocket hijacking); guardRequest
  // already did this, repeated here so the loopback bypass below can never skip it.
  // WebSocket always requires authentication (unless local connection)
  if (pathname === "/ws" || pathname === "/ws/events") {
    if (!wsOriginAllowed(req, GUARD)) {
      return new Response("Forbidden", { status: 403 });
    }
    const isLocal = isLocalConnection(req);
    if (!isLocal) {
      const session = getSession(req);
      if (!session) {
        return new Response("Unauthorized", { status: 401 });
      }
    }

    // Check connection limit
    const totalClients = wsClients.size + eventClients.size;
    if (totalClients >= MAX_WS_CLIENTS && !isLocal) {
      return new Response("Too Many Connections", { status: 429 });
    }

    // WebSocket upgrade — /ws/events streams raw events, /ws streams aggregated state
    if (pathname === "/ws/events") {
      const upgraded = server.upgrade(req, {
        data: { type: "events", lastEventId: 0 },
      });
      if (upgraded) return undefined as unknown as Response;
      return new Response("WebSocket upgrade failed", { status: 400 });
    }
    if (pathname === "/ws") {
      const upgraded = server.upgrade(req, { data: undefined });
      if (upgraded) return undefined as unknown as Response;
      return new Response("WebSocket upgrade failed", { status: 400 });
    }
  }

  // ── HTTP Auth gate ───────────────────────────────────────────
  // If auth is enabled, enforce it on all other remaining routes
  // Fleet routes were already authenticated by guardRequest (fleet token or session).
  if (isAuthEnabled() && !isFleetRoute(pathname)) {
    const session = getSession(req);
    if (!session) {
      return new Response(null, {
        status: 302,
        headers: { Location: "/login" },
      });
    }
  }

  // ── Protected routes ──────────────────────────────────────────

  // REST: fleet state
  if (pathname === "/api/status") {
    return new Response(JSON.stringify(getFleetState()), {
      headers: { "Content-Type": "application/json", ...CORS_HEADERS },
    });
  }

  // REST: pipeline detail for a specific issue (only exact /api/pipeline/:num)
  if (/^\/api\/pipeline\/\d+$/.test(pathname)) {
    const issueNum = parseInt(pathname.split("/")[3] || "0");
    if (!issueNum || isNaN(issueNum)) {
      return new Response(JSON.stringify({ error: "Invalid issue number" }), {
        status: 400,
        headers: { "Content-Type": "application/json", ...CORS_HEADERS },
      });
    }
    return new Response(JSON.stringify(getPipelineDetail(issueNum)), {
      headers: { "Content-Type": "application/json", ...CORS_HEADERS },
    });
  }

  // REST: historical metrics aggregated from events.jsonl
  if (pathname === "/api/metrics/history") {
    const period = parseInt(url.searchParams.get("period") || "7");
    const doraPeriod = period > 0 && period <= 365 ? period : 7;
    return new Response(JSON.stringify(getMetricsHistory(doraPeriod)), {
      headers: { "Content-Type": "application/json", ...CORS_HEADERS },
    });
  }

  // REST: enhanced activity feed with pagination and filtering
  if (pathname === "/api/activity") {
    const limit = Math.min(parseInt(url.searchParams.get("limit") || "50"), 200);
    const offset = parseInt(url.searchParams.get("offset") || "0");
    const typeFilter = url.searchParams.get("type") || "all";
    const issueFilter = url.searchParams.get("issue") || "";
    return new Response(
      JSON.stringify(getActivityFeed(limit, offset, typeFilter, issueFilter)),
      { headers: { "Content-Type": "application/json", ...CORS_HEADERS } },
    );
  }

  // REST: Agent heartbeats
  if (pathname === "/api/agents") {
    return new Response(JSON.stringify(getAgents()), {
      headers: { "Content-Type": "application/json", ...CORS_HEADERS },
    });
  }

  // REST: Timeline (Gantt data)
  if (pathname === "/api/timeline") {
    const hours = parseInt(url.searchParams.get("range") || "24h") || 24;
    return new Response(JSON.stringify(getTimeline(hours)), {
      headers: { "Content-Type": "application/json", ...CORS_HEADERS },
    });
  }

  // REST: Linear integration status
  if (pathname === "/api/linear/status") {
    return new Response(JSON.stringify(getLinearStatus()), {
      headers: { "Content-Type": "application/json", ...CORS_HEADERS },
    });
  }

  // REST: current user info
  if (pathname === "/api/me") {
    if (!isAuthEnabled()) {
      return new Response(
        JSON.stringify({ username: "local", avatarUrl: "", isAdmin: true, role: "admin" }),
        { headers: { "Content-Type": "application/json", ...CORS_HEADERS } },
      );
    }
    const session = getSession(req);
    if (!session) {
      return new Response(JSON.stringify({ error: "Not authenticated" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(
      JSON.stringify({
        username: session.githubUser,
        avatarUrl: session.avatarUrl,
        isAdmin: session.isAdmin,
        role: normalizeRole(session.role) ?? "viewer",
      }),
      { headers: { "Content-Type": "application/json", ...CORS_HEADERS } },
    );
  }

  // ── Interventions, Emergency Brake & Daemon Control (dashboard/routes/interventions.ts) ──
  const interventionRes = await handleInterventionsAndDaemonRoute(req, pathname, {
    home: HOME,
    daemonStatePath: DAEMON_STATE,
    readDaemonState,
    activeJob,
    runBulkIntervention,
    runActions,
    treeOk,
    runEmergencyBrake,
    startLocalDaemon,
    stopLocalDaemon,
    signalPid,
    auditActor,
    appendAuditLog,
  });
  if (interventionRes) return interventionRes;

  // ── Logs, Pipeline Inspection, Breaker, Artifacts, Plans & Events (dashboard/routes/logs.ts) ──
  const logsRes = handleLogsAndInspectRoute(req, pathname, {
    home: HOME,
    logsDir: LOGS_DIR,
    readFileOr,
    stripAnsi,
    findWorktreeBase,
    readWorktreeDiff,
    readWorktreeChangedFiles,
    readEvents,
    getPlanContent,
    ghCached,
    fetchGithubIssueSummary,
    evaluateBreakerSnapshot,
    resolveArtifactContent,
    createLogSseResponse,
  });
  if (logsRes) return logsRes;

  // ── DB, Queue, Cost, Context Efficiency & DORA Trend (dashboard/routes/telemetry.ts) ──
  const telemetryRes = handleTelemetryRoute(pathname, url, {
    readEvents,
    readDaemonState,
    getCostInfo,
    modelPricing: MODEL_PRICING,
    calculateDoraGrades,
    dbQueryEvents,
    dbQueryJobs,
    dbQueryCostsToday,
    dbQueryHeartbeats,
    getDb,
  });
  if (telemetryRes) return telemetryRes;

  // REST: Quality & Frontier (A2A Agent Card + per-model ROI)
  const frontier = await handleFrontierRoute(req, url, { home: HOME });
  if (frontier) return frontier;
  const quality = handleQualityRoute(req, url, { home: HOME, stateDir: process.env.SHIPWRIGHT_STATE_DIR });
  if (quality) return quality;

  // ── Memory & Patrol (dashboard/routes/memory.ts) ──
  const memoryRes = handleMemoryAndPatrolRoute(pathname, {
    memoryDir: MEMORY_DIR,
    readMemoryFiles,
    readEvents,
  });
  if (memoryRes) return memoryRes;

  const analyticsResponse = handleAnalyticsMetricsRoute(pathname, url, { readEvents, readDaemonState });
  if (analyticsResponse) return analyticsResponse;

  // ── Alerts & Pipeline Predictions (dashboard/routes/alerts.ts) ──
  const alertsRes = handleAlertsAndPredictionsRoute(req, pathname, {
    heartbeatDir: HEARTBEAT_DIR,
    readEvents,
    readDaemonState,
    getCostInfo,
    getFleetState,
    getMetricsHistory,
  });
  if (alertsRes) return alertsRes;

  // ── Machine Registry & Join Tokens (dashboard/routes/machines.ts) ──
  const machinesRes = await handleMachinesAndTokensRoute(req, pathname, url, {
    daemonStatePath: DAEMON_STATE,
    machineHealthFile: MACHINE_HEALTH_FILE,
    joinTokensFile: JOIN_TOKENS_FILE,
    readFileOr,
    readMachinesFile,
    writeMachinesFile,
    getMachines,
    getAgents,
    enrichMachineHealth,
    validateMachineFields,
    scaleRemoteDaemon,
    checkRemoteDaemonHealth,
    validateDashboardUrl,
    joinCommand,
    readJoinTokensFile,
    sanitizeJoinTokenMetadata,
  });
  if (machinesRes) return machinesRes;

  // ── Notifications, RBAC & Audit Log (dashboard/routes/notifications.ts) ──
  const notifRes = await handleNotificationsAndRbacRoute(req, pathname, {
    auditLogFile: AUDIT_LOG_FILE,
    readFileOr,
    loadNotificationConfig,
    saveNotificationConfig,
    validateWebhookUrl,
    sendNotifications,
    loadRBACConfig,
    saveRBACConfig,
    appendAuditLog,
  });
  if (notifRes) return notifRes;

  // ── Approval Gates, Quality Gates & Daemon Config/Patrol (dashboard/routes/gates.ts) ──
  const gatesRes = await handleGatesAndDaemonRoute(req, pathname, {
    home: HOME,
    budgetFile: BUDGET_FILE,
    readFileOr,
    findWorktreeBase,
    auditActor,
    appendAuditLog,
    getCostInfo,
    triggerDaemonPatrol,
  });
  if (gatesRes) return gatesRes;

  // ── Multi-Developer Team, Connect, Claims & CI Webhooks (dashboard/routes/team.ts) ──
  const teamRes = await handleTeamRoute(req, pathname, url, {
    home: HOME,
    teamEventsFile: TEAM_EVENTS_FILE,
    fleetToken: GUARD.fleetToken,
    inviteTokens,
    developerRegistry,
    presentedToken,
    tokenMatches,
    lookupInvite: (token) => lookupConstantTime(inviteTokens, token)?.[1],
    validateDashboardUrl,
    teamJoinCommand,
    isWorkerTokenValid: (p) => verifyWorkerCredential(readWorkerCredentialsFile(), p) !== null,
    saveDeveloperRegistry,
    saveInviteTokens,
    getTeamState,
    broadcastFleetUpdate: () => {
      if (wsClients.size > 0) broadcastToClients(getFleetState());
    },
  });
  if (teamRes) return teamRes;

  // Static files from public/
  const staticResponse = serveStaticFile(pathname);
  if (staticResponse) return staticResponse;

  return new Response("Not Found", { status: 404 });
}

const server = Bun.serve<WsData>({
  port: PORT,
  hostname: HOST,

  async fetch(req, server) {
    if (
      /^\/api\/(intervention\/|emergency-brake)/.test(new URL(req.url).pathname)
    )
      server.timeout(req, 60);
    const presented = presentedToken(req);
    const workerTokenValid =
      verifyWorkerCredential(readWorkerCredentialsFile(), presented) !== null;
    const fleetTokenValid =
      tokenMatches(GUARD.fleetToken, presented) || workerTokenValid;
    const hasSession = isAuthEnabled() && getSession(req) !== null;
    const blocked = guardRequest(req, GUARD, hasSession, workerTokenValid);
    if (blocked) return withSecurityHeaders(withCors(blocked, req, GUARD));
    // Role authorization for every mutating route, before any handler runs (#8720).
    const denied = authorizeRequest(req, {
      authEnabled: isAuthEnabled(),
      fleetTokenValid,
      sessionRole: isAuthEnabled() ? getSession(req)?.role : undefined,
    });
    if (denied) return withSecurityHeaders(withCors(denied, req, GUARD));
    return withSecurityHeaders(
      withCors(await routeRequest(req, server), req, GUARD),
    );
  },

  websocket: {
    open(ws) {
      const data = ws.data as
        { type?: string; lastEventId?: number } | undefined;
      if (data?.type === "events") {
        eventClients.add(ws);
        // Event clients get events via broadcastNewEvents; no initial state
      } else {
        wsClients.add(ws);
        // Initial state goes out on the next tick, not inside open(): keep handler work minimal
        // (see CPU_CORES), and skip it if the client already dropped.
        setTimeout(() => {
          if (wsClients.has(ws))
            safeSend(ws, JSON.stringify(getFleetState()), wsClients);
        }, 0);
      }
    },
    message(_ws, _message) {
      // Clients don't send meaningful messages; server is push-only
    },
    close(ws) {
      wsClients.delete(ws);
      eventClients.delete(ws);
    },
  },
});

// Start background tasks
startEventsWatcher();
loadSessions();
loadDeveloperRegistry();
loadInviteTokens();
const pushInterval = setInterval(periodicPush, WS_PUSH_INTERVAL_MS);

// Stale claim reaper — runs every 5 minutes
const staleClaimInterval = setInterval(
  () => {
    try {
      const twoHoursAgo = Date.now() - 2 * 60 * 60 * 1000;
      for (const [key, dev] of developerRegistry) {
        if (dev.last_heartbeat < twoHoursAgo && dev.last_heartbeat > 0) {
          // Check if this developer has claimed issues via labels.
          // machine_name comes from public /api/connect/* — releaseStaleClaims
          // validates it and uses argv-based gh calls (no shell).
          try {
            releaseStaleClaims(dev.machine_name);
          } catch {
            /* gh may not be available or no issues found */
          }
        }
      }
    } catch {
      /* reaper errors are non-fatal */
    }
  },
  5 * 60 * 1000,
);

// Invite token cleanup — runs every 15 minutes
const inviteCleanupInterval = setInterval(
  () => {
    try {
      const now = Date.now();
      let removed = 0;
      for (const [key, entry] of inviteTokens) {
        if (new Date(entry.expires_at).getTime() < now) {
          inviteTokens.delete(key);
          removed++;
        }
      }
      if (removed > 0) saveInviteTokens();
    } catch {
      /* cleanup errors are non-fatal */
    }
  },
  15 * 60 * 1000,
);

// Graceful shutdown
process.on("SIGINT", () => {
  clearInterval(pushInterval);
  clearInterval(staleClaimInterval);
  clearInterval(inviteCleanupInterval);
  if (eventsWatcher) eventsWatcher.close();
  if (db) {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }
  for (const ws of wsClients) {
    try {
      ws.close(1001, "Server shutting down");
    } catch {
      // ignore
    }
  }
  for (const ws of eventClients) {
    try {
      ws.close(1001, "Server shutting down");
    } catch {
      // ignore
    }
  }
  wsClients.clear();
  eventClients.clear();
  server.stop();
  process.exit(0);
});

// ─── Startup banner ──────────────────────────────────────────────────
const authModeLabel = (() => {
  const m = getAuthMode();
  if (m === "oauth")
    return `${GREEN}\u25CF${RESET} Auth: GitHub OAuth (repo: ${DASHBOARD_REPO})`;
  if (m === "pat")
    return `${GREEN}\u25CF${RESET} Auth: PAT-verified (repo: ${DASHBOARD_REPO})`;
  return `${DIM}\u25CB Auth: disabled (set GITHUB_PAT + DASHBOARD_REPO, or GITHUB_CLIENT_ID + GITHUB_CLIENT_SECRET + DASHBOARD_REPO)${RESET}`;
})();

console.log(
  `\n  ${CYAN}\u2693${RESET} ${BOLD}Shipwright Fleet Command${RESET}`,
);
console.log(
  `  ${GREEN}\u25CF${RESET} Dashboard: ${ULINE}http://localhost:${server.port}${RESET}`,
);
console.log(
  `  ${GREEN}\u25CF${RESET} API:       ${ULINE}http://localhost:${server.port}/api/status${RESET}`,
);
console.log(
  `  ${GREEN}\u25CF${RESET} WebSocket: ${ULINE}ws://localhost:${server.port}/ws${RESET} | ${ULINE}/ws/events${RESET}`,
);
console.log(
  `  ${GREEN}\u25CF${RESET} Health:    ${ULINE}http://localhost:${server.port}/api/health${RESET}`,
);
console.log(`  ${authModeLabel}`);
// Never print the token itself, only whether one is set.
console.log(
  `  ${DIM}Fleet token: ${GUARD.fleetToken ? "configured" : "not set (loopback only)"} | Allowed origins: ${GUARD.allowedOrigins.join(", ")} (add more with SW_DASHBOARD_ORIGINS)${RESET}`,
);
console.log(
  `  ${DIM}Push interval: ${WS_PUSH_INTERVAL_MS}ms | File watcher: ${eventsWatcher ? "active" : "fallback to interval"}${RESET}\n`,
);
