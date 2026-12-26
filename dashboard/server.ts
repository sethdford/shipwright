import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CORS_HEADERS } from "./middleware/constants.js";
import { currentAlerts, handleAlertsAndPredictionsRoute } from "./routes/alerts.js";
import { handleAnalyticsMetricsRoute } from "./routes/analytics.js";
import { handleFrontierRoute } from "./routes/frontier.js";
import { handleGatesAndDaemonRoute } from "./routes/gates.js";
import { handleGitHubAuthCallback, handleGitHubPatLogin } from "./routes/github-auth.js";
import { handleGitHubWebhookRoute } from "./routes/github-webhook.js";
import { handleInterventionsAndDaemonRoute, pauseIntake } from "./routes/interventions.js";
import { handleJoinRoutes, joinCommand, teamJoinCommand, validateDashboardUrl } from "./routes/join.js";
import { handleLogsAndInspectRoute } from "./routes/logs.js";
import { handleMachinesAndTokensRoute } from "./routes/machines.js";
import { handleMemoryAndPatrolRoute } from "./routes/memory.js";
import { handleNotificationsAndRbacRoute } from "./routes/notifications.js";
import { handleQualityRoute } from "./routes/quality.js";
import { handleTeamRoute } from "./routes/team.js";
import { handleTelemetryRoute } from "./routes/telemetry.js";
import { isAgentCall } from "./services/agent-access.js";
import { sanitizeJoinTokenMetadata, verifyWorkerCredential } from "./services/auth-flow.js";
import { evaluateBreakerSnapshot, resolveArtifactContent } from "./services/durability-reader.js";
import { createFeedReader } from "./services/factory-feed.js";
import { issueInPath } from "./services/issue-ref.js";
import { validateWebhookUrl } from "./services/metrics-transforms.js";
import { createLogSseResponse } from "./services/pipeline-detail.js";
import {
  guardRequest, isExposed, isFleetRoute, isLoopbackRequest, loadGuardConfig,
  presentedToken, readFleetToken, startupProblem, tokenMatches, withCors, wsOriginAllowed,
} from "./services/request-guard.js";
import { authorizeRequest, normalizeRole } from "./services/route-authz.js";
import { runActions, runBulkIntervention, runEmergencyBrake, treeOk } from "./services/run-interventions.js";
import { inlinePageHeaders, withSecurityHeaders } from "./services/security-headers.js";
import { createServerDb } from "./services/server-db.js";
import { createFleetStateService } from "./services/server-fleet-state.js";
import { createGitHubOAuth } from "./services/server-github-oauth.js";
import { printStartupBanner, registerGracefulShutdown } from "./services/server-lifecycle.js";
import { createMachinesStore } from "./services/server-machines-store.js";
import { createNotificationService } from "./services/server-notifications.js";
import { createSessionStore } from "./services/server-sessions.js";
import { serveStaticFile } from "./services/server-static.js";
import { createTeamStore } from "./services/server-team-store.js";
import { createWsHub } from "./services/server-ws.js";
import { serveSharedPage } from "./services/shared-page.js";
import {
  a2aCommands, answerRun, checkRemoteDaemonHealth, fetchGithubIssueSummary, processWebhook, readFactoryFeed, readWorktreeChangedFiles, readWorktreeDiff, scaleRemoteDaemon, startLocalDaemon, stopLocalDaemon, triggerDaemonPatrol, validateMachineFields,
} from "./services/subprocess-guards.js";
import type { AuthMode, HealthResponse, WsData } from "./types/server.js";

const PORT = parseInt(process.argv[2] || process.env.SHIPWRIGHT_DASHBOARD_PORT || "8767", 10);
const HOST = process.env.SW_DASHBOARD_HOST || "127.0.0.1";
const HOME = process.env.HOME || "";
const PUBLIC_DIR = join(import.meta.dir, "public");
let PKG_VERSION = "18.1.0";
try { PKG_VERSION = (JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf-8")) as { version?: string }).version || PKG_VERSION; } catch {}
const WS_PUSH_INTERVAL_MS = 2000;
const NOTIFY_INTERVAL_MS = 10_000;
const MAX_WS_CLIENTS = 50;
const GITHUB_CLIENT_ID = process.env.GITHUB_CLIENT_ID || "";
const GITHUB_CLIENT_SECRET = process.env.GITHUB_CLIENT_SECRET || "";
const GITHUB_PAT = process.env.GITHUB_PAT || "";
const DASHBOARD_REPO = process.env.DASHBOARD_REPO || "";
const AUTH_MODE: AuthMode =
  GITHUB_CLIENT_ID && GITHUB_CLIENT_SECRET && DASHBOARD_REPO ? "oauth" : GITHUB_PAT && DASHBOARD_REPO ? "pat" : "none";

const fleetToken = readFleetToken(process.env, (p) => readFileSync(p, "utf-8"));
if (fleetToken.error !== undefined) { console.error(`✗ dashboard: ${fleetToken.error}`); process.exit(1); }
const GUARD = loadGuardConfig({ ...process.env, SHIPWRIGHT_FLEET_TOKEN: fleetToken.token }, HOST, PORT);
const guardErr = startupProblem(GUARD, AUTH_MODE !== "none", AUTH_MODE);
if (guardErr) { console.error(`✗ dashboard: ${guardErr}`); process.exit(1); }

const startTime = Date.now();
const db = createServerDb(join(HOME, ".shipwright", "shipwright.db"));
const sessions = createSessionStore({ home: HOME, guard: GUARD, sessionTtlMs: 24 * 60 * 60 * 1000 });
const teamStore = createTeamStore(HOME);
const machinesStore = createMachinesStore(HOME);
const feed = createFeedReader({
  load: readFactoryFeed,
  report: (problem) => console.error(`✗ dashboard: could not read the runs, so the page shows what it had: ${problem}`),
});
const fleet = createFleetStateService({ home: HOME, db, feed, machinesStore, teamStore, githubPat: GITHUB_PAT, dashboardRepo: DASHBOARD_REPO });
const notifier = createNotificationService({ home: HOME, readEvents: fleet.readEvents, refresh: feed.refresh, readFileOr: fleet.readFileOr, readAlerts: () => currentAlerts(fleet) });
const oauth = createGitHubOAuth({
  clientId: GITHUB_CLIENT_ID, clientSecret: GITHUB_CLIENT_SECRET, dashboardRepo: DASHBOARD_REPO,
  githubPat: GITHUB_PAT, allowedPermissions: ["admin", "write"], guard: GUARD, authMode: AUTH_MODE, sessionStore: sessions,
});
const wsHub = createWsHub({ home: HOME, getFleetState: fleet.getFleetState, checkAndNotifyNewEvents: notifier.checkAndNotifyNewEvents, db });
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...CORS_HEADERS } });

async function handlePublicRoutes(req: Request, pathname: string, url: URL): Promise<Response | null> {
  const shared = serveSharedPage(HOME, req.method, pathname);
  if (shared) return shared;
  if (pathname === "/api/health") {
    const health: HealthResponse = { status: "ok", uptime_s: Math.floor((Date.now() - startTime) / 1000), connections: wsHub.wsClients.size };
    return json(health);
  }
  if (pathname === "/api/ws-status" && req.method === "GET") {
    return json({ status: "ok", websocket: { active_connections: wsHub.wsClients.size, server_running: true }, timestamp: new Date().toISOString() });
  }
  const joinRes = handleJoinRoutes(req, pathname, {
    dashboardUrl: `${url.protocol}//${url.host}`,
    loadJoinTokens: machinesStore.readJoinTokensFile,
    saveJoinTokens: machinesStore.writeJoinTokensFile,
    saveWorkerCredential: machinesStore.appendWorkerCredential,
    lookupInvite: teamStore.lookupLiveInvite,
  });
  if (joinRes) return joinRes;
  return handleAuthRoutes(req, pathname, url);
}

async function handleAuthRoutes(req: Request, pathname: string, url: URL): Promise<Response | null> {
  if (pathname === "/login") {
    if (!oauth.isAuthEnabled) return serveStaticFile(PUBLIC_DIR, "/") ?? new Response("Dashboard not found", { status: 404 });
    return new Response(oauth.loginPageHTML(), { headers: inlinePageHeaders() });
  }
  if (pathname === "/auth/github") return oauth.authMode === "oauth" ? oauth.handleAuthGitHub() : new Response("OAuth not configured", { status: 500 });
  if (pathname === "/auth/callback") return oauth.authMode === "oauth" ? handleGitHubAuthCallback(url, req, oauth.buildRouteDeps()) : new Response("OAuth not configured", { status: 500 });
  if (pathname === "/auth/pat-login" && req.method === "POST") {
    return oauth.authMode === "pat" ? handleGitHubPatLogin(req, oauth.buildRouteDeps()) : new Response("PAT auth not configured", { status: 500 });
  }
  if (pathname === "/auth/logout") {
    if (req.method === "POST") return oauth.handleAuthLogout(req);
    if (req.method === "GET") return new Response(oauth.logoutConfirmHTML(), { headers: inlinePageHeaders() });
    return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, POST" } });
  }
  return null;
}

function handleWsUpgrade(req: Request, pathname: string, server: Bun.Server<WsData>): Response | undefined {
  if (!wsOriginAllowed(req, GUARD)) return new Response("Forbidden", { status: 403 });
  const isLocal = !isExposed(GUARD) && isLoopbackRequest(req);
  if (!isLocal && !sessions.getSession(req)) return new Response("Unauthorized", { status: 401 });
  if (wsHub.wsClients.size + wsHub.eventClients.size >= MAX_WS_CLIENTS && !isLocal) {
    return new Response("Too Many Connections", { status: 429 });
  }
  if (pathname === "/ws/events") {
    return server.upgrade(req, { data: { type: "events", lastEventId: 0 } }) ? undefined : new Response("WebSocket upgrade failed", { status: 400 });
  }
  if (pathname === "/ws") {
    return server.upgrade(req, { data: undefined }) ? undefined : new Response("WebSocket upgrade failed", { status: 400 });
  }
  return new Response("WebSocket upgrade failed", { status: 400 });
}

function handleCoreApiRoutes(req: Request, pathname: string, url: URL): Response | null {
  if (pathname === "/api/status") return json(fleet.getFleetState());
  if (/^\/api\/pipeline\/[^/]+$/.test(pathname)) {
    const issue = issueInPath(pathname);
    return issue ? json(fleet.getPipelineDetail(issue)) : json({ error: "Invalid issue number" }, 400);
  }
  if (pathname === "/api/metrics/history") {
    const p = parseInt(url.searchParams.get("period") || "7", 10);
    return json(fleet.getMetricsHistory(p > 0 && p <= 365 ? p : 7));
  }
  if (pathname === "/api/activity") {
    return json(fleet.getActivityFeed(
      Math.min(parseInt(url.searchParams.get("limit") || "50", 10), 200),
      parseInt(url.searchParams.get("offset") || "0", 10),
      url.searchParams.get("type") || "all",
      url.searchParams.get("issue") || "",
    ));
  }
  if (pathname === "/api/agents") return json(fleet.getAgents());
  if (pathname === "/api/timeline") return json(fleet.getTimeline(parseInt(url.searchParams.get("range") || "24h", 10) || 24));
  if (pathname === "/api/linear/status") return json(fleet.getLinearStatus());
  if (pathname === "/api/me") {
    if (!oauth.isAuthEnabled) return json({ username: "local", avatarUrl: "", isAdmin: true, role: "admin" });
    const s = sessions.getSession(req);
    if (!s) return new Response(JSON.stringify({ error: "Not authenticated" }), { status: 401, headers: { "Content-Type": "application/json" } });
    return json({ username: s.githubUser, avatarUrl: s.avatarUrl, isAdmin: s.isAdmin, role: normalizeRole(s.role) ?? "viewer" });
  }
  return null;
}

async function handleOpsRoutes(req: Request, pathname: string, url: URL): Promise<Response | null> {
  // Stopping a run needs the runs of this moment, not those of the last page update.
  if (/^\/(a2a$|api\/(intervention\/|daemon\/stop|emergency-brake|approval-gates|frontier\/hitl))/.test(pathname)) await feed.refresh();
  const interventionRes = await handleInterventionsAndDaemonRoute(req, pathname, {
    home: HOME, readDaemonState: fleet.readDaemonState,
    activeJob: fleet.activeJob, runBulkIntervention, runActions, answerRun, treeOk, runEmergencyBrake,
    startLocalDaemon, stopLocalDaemon, auditActor: sessions.auditActor, appendAuditLog: sessions.appendAuditLog,
  });
  if (interventionRes) return interventionRes;
  const logsRes = handleLogsAndInspectRoute(req, pathname, {
    logFileOf: fleet.logFileOf, readFileOr: fleet.readFileOr, stripAnsi: fleet.stripAnsi,
    findWorktreeBase: fleet.findWorktreeBase, readWorktreeDiff, readWorktreeChangedFiles,
    readEvents: fleet.readEvents, routing: () => fleet.told()?.routing ?? [], getPlanContent: fleet.getPlanContent, ghCached: fleet.ghCached,
    fetchGithubIssueSummary, evaluateBreakerSnapshot, resolveArtifactContent, createLogSseResponse,
  });
  if (logsRes) return logsRes;
  const telemetryRes = handleTelemetryRoute(pathname, url, {
    readEvents: fleet.readEvents, readDaemonState: fleet.readDaemonState, getCostInfo: fleet.getCostInfo,
    modelPricing: fleet.modelPricing, calculateDoraGrades: fleet.calculateDoraGrades,
    dbQueryEvents: db.queryEvents, dbQueryJobs: db.queryJobs, dbQueryCostsToday: db.queryCostsToday,
    dbQueryHeartbeats: db.queryHeartbeats, getDb: db.getDb,
  });
  if (telemetryRes) return telemetryRes;
  return (await handleFrontierRoute(req, url, { home: HOME, version: PKG_VERSION, readEvents: fleet.readEvents, a2a: a2aCommands, hitl: { answerRun, brake: (actor) => { pauseIntake(HOME, actor); return runEmergencyBrake(fleet.readDaemonState()); } } }))
    ?? handleQualityRoute(req, url, { home: HOME, stateDir: process.env.SHIPWRIGHT_STATE_DIR, readEvents: fleet.readEvents, told: fleet.told })
    ?? handleMemoryAndPatrolRoute(pathname, { memoryDir: fleet.memoryDir, readMemoryFiles: fleet.readMemoryFiles, readEvents: fleet.readEvents, memory: () => fleet.told()?.memory ?? null })
    ?? handleAnalyticsMetricsRoute(pathname, url, { readEvents: fleet.readEvents, readDaemonState: fleet.readDaemonState })
    ?? handleAlertsAndPredictionsRoute(req, pathname, fleet);
}

async function handleAdminRoutes(req: Request, pathname: string, url: URL): Promise<Response | null> {
  const machinesRes = await handleMachinesAndTokensRoute(req, pathname, url, {
    readDaemonState: fleet.readDaemonState, machineHealthFile: machinesStore.machineHealthFile,
    joinTokensFile: machinesStore.joinTokensFile, readFileOr: fleet.readFileOr,
    readMachinesFile: machinesStore.readMachinesFile, writeMachinesFile: machinesStore.writeMachinesFile,
    getMachines: fleet.getMachines, getAgents: fleet.getAgents, enrichMachineHealth: machinesStore.enrichMachineHealth,
    validateMachineFields, scaleRemoteDaemon, checkRemoteDaemonHealth, validateDashboardUrl,
    joinCommand, readJoinTokensFile: machinesStore.readJoinTokensFile, sanitizeJoinTokenMetadata,
  });
  if (machinesRes) return machinesRes;
  const notifRes = await handleNotificationsAndRbacRoute(req, pathname, {
    auditLogFile: sessions.auditLogFile, readFileOr: fleet.readFileOr,
    loadNotificationConfig: notifier.loadNotificationConfig, saveNotificationConfig: notifier.saveNotificationConfig,
    validateWebhookUrl, sendNotifications: notifier.sendNotifications,
    loadRBACConfig: sessions.loadRBACConfig, saveRBACConfig: sessions.saveRBACConfig, appendAuditLog: sessions.appendAuditLog,
  });
  if (notifRes) return notifRes;
  const gatesRes = await handleGatesAndDaemonRoute(req, pathname, {
    home: HOME, readFileOr: fleet.readFileOr,
    findWorktreeBase: fleet.findWorktreeBase, auditActor: sessions.auditActor, answerRun, waitingRuns: () => feed.latest()?.waiting ?? [],
    appendAuditLog: sessions.appendAuditLog, getCostInfo: fleet.getCostInfo, triggerDaemonPatrol,
  });
  if (gatesRes) return gatesRes;
  return handleTeamRoute(req, pathname, url, {
    home: HOME, teamEventsFile: teamStore.teamEventsFile, fleetToken: GUARD.fleetToken,
    inviteTokens: teamStore.inviteTokens, developerRegistry: teamStore.developerRegistry,
    presentedToken, tokenMatches, lookupInvite: teamStore.lookupInviteRaw, validateDashboardUrl, teamJoinCommand,
    isWorkerTokenValid: (p) => verifyWorkerCredential(machinesStore.readWorkerCredentialsFile(), p) !== null,
    saveDeveloperRegistry: teamStore.saveDeveloperRegistry, saveInviteTokens: teamStore.saveInviteTokens,
    getTeamState: teamStore.getTeamState, broadcastFleetUpdate: wsHub.broadcastFleetUpdate,
  });
}

async function routeRequest(req: Request, server: Bun.Server<WsData>, isAgent: boolean): Promise<Response | undefined> {
  const url = new URL(req.url);
  const { pathname } = url;
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
  const pub = (await handlePublicRoutes(req, pathname, url))
    ?? (await handleGitHubWebhookRoute(req, pathname, { home: HOME, processWebhook }));
  if (pub) return pub;
  if (pathname === "/ws" || pathname === "/ws/events") return handleWsUpgrade(req, pathname, server);
  if (oauth.isAuthEnabled && !isAgent && !isFleetRoute(pathname) && !sessions.getSession(req)) {
    return new Response(null, { status: 302, headers: { Location: "/login" } });
  }
  return handleCoreApiRoutes(req, pathname, url)
    ?? (await handleOpsRoutes(req, pathname, url))
    ?? (await handleAdminRoutes(req, pathname, url))
    ?? serveStaticFile(PUBLIC_DIR, pathname)
    ?? new Response("Not Found", { status: 404 });
}

await feed.refresh();
const server = Bun.serve<WsData>({
  port: PORT,
  hostname: HOST,
  async fetch(req, srv) {
    if (/^\/(a2a$|api\/(intervention\/|daemon\/stop|emergency-brake|approval-gates|frontier\/hitl))/.test(new URL(req.url).pathname)) srv.timeout(req, 60);
    const presented = presentedToken(req);
    const workerValid = verifyWorkerCredential(machinesStore.readWorkerCredentialsFile(), presented) !== null;
    const fleetValid = tokenMatches(GUARD.fleetToken, presented) || workerValid;
    const hasSession = oauth.isAuthEnabled && sessions.getSession(req) !== null;
    const blocked = guardRequest(req, GUARD, hasSession, workerValid);
    if (blocked) return withSecurityHeaders(withCors(blocked, req, GUARD));
    const isAgent = isAgentCall(req);
    const denied = isAgent ? null : authorizeRequest(req, {
      authEnabled: oauth.isAuthEnabled,
      fleetTokenValid: fleetValid,
      sessionRole: oauth.isAuthEnabled ? sessions.getSession(req)?.role : undefined,
    });
    if (denied) return withSecurityHeaders(withCors(denied, req, GUARD));
    return withSecurityHeaders(withCors(await routeRequest(req, srv, isAgent), req, GUARD));
  },
  websocket: {
    open: (ws) => wsHub.openSocket(ws),
    message: () => {},
    close: (ws) => wsHub.closeSocket(ws),
  },
});

wsHub.startEventsWatcher();
sessions.loadSessions();
teamStore.loadDeveloperRegistry();
teamStore.loadInviteTokens();
registerGracefulShutdown({
  intervals: [
    setInterval(wsHub.periodicPush, WS_PUSH_INTERVAL_MS),
    setInterval(notifier.lookForNews, NOTIFY_INTERVAL_MS),
    setInterval(teamStore.reapStaleClaims, 5 * 60 * 1000),
    setInterval(teamStore.cleanupExpiredInvites, 15 * 60 * 1000),
  ],
  onShutdown: () => { wsHub.shutdown(); db.close(); server.stop(); },
});
printStartupBanner({
  port: server.port ?? PORT, authMode: AUTH_MODE, dashboardRepo: DASHBOARD_REPO,
  guard: GUARD, wsPushIntervalMs: WS_PUSH_INTERVAL_MS, watcherActive: wsHub.isWatcherActive(),
});
