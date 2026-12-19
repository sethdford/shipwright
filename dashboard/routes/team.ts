import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CORS_HEADERS } from "../middleware/constants.js";
import { handleClaim, handleClaimRelease } from "../services/claims.js";

export interface InviteToken {
  token: string;
  created_at: string;
  expires_at: string;
}

export interface DeveloperNode {
  developer_id: string;
  machine_name: string;
  hostname: string;
  platform: string;
  last_heartbeat: number;
  daemon_running: boolean;
  daemon_pid: number | null;
  active_jobs: unknown[];
  queued: unknown[];
  events_since: number;
}

export interface TeamRouteDeps {
  home: string;
  teamEventsFile: string;
  fleetToken: string | undefined;
  inviteTokens: Map<string, InviteToken>;
  developerRegistry: Map<string, DeveloperNode>;
  presentedToken: (req: Request) => string | null;
  tokenMatches: (expected: string, got: string | null) => boolean;
  lookupInvite: (token: string) => InviteToken | undefined;
  validateDashboardUrl: (raw: string) => string | null;
  teamJoinCommand: (url: string) => string;
  isWorkerTokenValid: (presented: string | null) => boolean;
  saveDeveloperRegistry: () => void;
  saveInviteTokens: () => void;
  getTeamState: () => unknown;
  broadcastFleetUpdate: () => void;
}

function jsonRes(payload: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json", ...extra, ...CORS_HEADERS },
  });
}

function checkHeartbeatAuth(req: Request, body: Record<string, unknown>, deps: TeamRouteDeps): Response | null {
  const presented = deps.presentedToken(req);
  const authorized =
    (Boolean(deps.fleetToken) && deps.tokenMatches(deps.fleetToken!, presented)) ||
    deps.isWorkerTokenValid(presented);
  if (deps.inviteTokens.size === 0 || authorized) return null;
  const authToken = body.invite_token || (req.headers.get("authorization") || "").replace("Bearer ", "");
  if (authToken) {
    const entry = deps.lookupInvite(String(authToken));
    if (!entry || new Date(entry.expires_at).getTime() < Date.now()) {
      return jsonRes({ error: "Invalid or expired invite token" }, 403);
    }
    return null;
  }
  const existingKey = `${body.developer_id}@${body.machine_name}`;
  if (!deps.developerRegistry.has(existingKey)) {
    return jsonRes({
      error: "Invite token required for new developers",
      hint: "Run: shipwright connect join --url <dashboard> (it asks for the invite token; never pass it as an argument)",
    }, 403);
  }
  return null;
}

async function handleHeartbeat(req: Request, deps: TeamRouteDeps): Promise<Response> {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const denied = checkHeartbeatAuth(req, body, deps);
    if (denied) return denied;
    const devId = String(body.developer_id || "");
    const machine = String(body.machine_name || "");
    deps.developerRegistry.set(`${devId}@${machine}`, {
      developer_id: devId,
      machine_name: machine,
      hostname: String(body.hostname || machine),
      platform: String(body.platform || "unknown"),
      last_heartbeat: Date.now(),
      daemon_running: Boolean(body.daemon_running),
      daemon_pid: (body.daemon_pid as number | null) || null,
      active_jobs: (body.active_jobs as DeveloperNode["active_jobs"]) || [],
      queued: (body.queued as number[]) || [],
      events_since: Number(body.events_since || 0),
    });
    if (Array.isArray(body.events)) {
      const dir = join(deps.home, ".shipwright");
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      const enriched = body.events
        .map((e) => JSON.stringify({ ...(e as Record<string, unknown>), from_developer: devId, from_machine: machine }))
        .join("\n");
      if (enriched) appendFileSync(deps.teamEventsFile, `${enriched}\n`);
    }
    deps.saveDeveloperRegistry();
    deps.broadcastFleetUpdate();
    return jsonRes({ ok: true, team_size: deps.developerRegistry.size });
  } catch (err) {
    return jsonRes({ ok: false, error: String(err) }, 500);
  }
}

async function handleDisconnect(req: Request, deps: TeamRouteDeps): Promise<Response> {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const key = `${body.developer_id}@${body.machine_name}`;
    const dev = deps.developerRegistry.get(key);
    if (dev) {
      dev.last_heartbeat = 0;
      dev.daemon_running = false;
      dev.daemon_pid = null;
      dev.active_jobs = [];
      deps.developerRegistry.set(key, dev);
      deps.saveDeveloperRegistry();
    }
    deps.broadcastFleetUpdate();
    return jsonRes({ ok: true });
  } catch (err) {
    return jsonRes({ ok: false, error: String(err) }, 500);
  }
}

async function handleInvite(req: Request, url: URL, deps: TeamRouteDeps): Promise<Response> {
  try {
    let rawHours = 24;
    try {
      const body = (await req.json()) as { expires_hours?: number };
      if (typeof body?.expires_hours === "number" && Number.isFinite(body.expires_hours)) {
        rawHours = Math.max(1, Math.min(168, Math.round(body.expires_hours)));
      }
    } catch { /* empty body -> default 24h */ }
    const token = crypto.randomUUID();
    const now = new Date();
    const expires = new Date(now.getTime() + rawHours * 60 * 60 * 1000);
    deps.inviteTokens.set(token, { token, created_at: now.toISOString(), expires_at: expires.toISOString() });
    deps.saveInviteTokens();
    const dashboardUrl = deps.validateDashboardUrl(`${url.protocol}//${url.host}`);
    if (!dashboardUrl) return jsonRes({ error: "invalid dashboard host" }, 400);
    return jsonRes(
      { token, join_url: dashboardUrl, command: deps.teamJoinCommand(dashboardUrl), expires_at: expires.toISOString(), expires_hours: rawHours },
      200,
      { "Cache-Control": "no-store" },
    );
  } catch (err) {
    return jsonRes({ error: String(err) }, 500);
  }
}

async function handleClaimAndWebhook(req: Request, pathname: string, deps: TeamRouteDeps): Promise<Response | null> {
  if (pathname === "/api/claim" && req.method === "POST") {
    try {
      const result = handleClaim(await req.json());
      return jsonRes(result.body, result.status);
    } catch (err) {
      return jsonRes({ approved: false, error: String(err) }, 500);
    }
  }
  if (pathname === "/api/claim/release" && req.method === "POST") {
    try {
      const result = handleClaimRelease(await req.json());
      return jsonRes(result.body, result.status);
    } catch (err) {
      return jsonRes({ ok: false, error: String(err) }, 500);
    }
  }
  if (pathname === "/api/webhook/ci" && req.method === "POST") {
    try {
      const body = (await req.json()) as Record<string, unknown>;
      const dir = join(deps.home, ".shipwright");
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      const event = { ...body, from_developer: "github-actions", from_machine: "ci", received_at: new Date().toISOString() };
      appendFileSync(deps.teamEventsFile, `${JSON.stringify(event)}\n`);
      deps.broadcastFleetUpdate();
      return jsonRes({ ok: true });
    } catch (err) {
      return jsonRes({ ok: false, error: String(err) }, 500);
    }
  }
  return null;
}

export async function handleTeamRoute(
  req: Request,
  pathname: string,
  url: URL,
  deps: TeamRouteDeps,
): Promise<Response | null> {
  if (pathname === "/api/connect/heartbeat" && req.method === "POST") return handleHeartbeat(req, deps);
  if (pathname === "/api/connect/disconnect" && req.method === "POST") return handleDisconnect(req, deps);
  if (pathname === "/api/team" && req.method === "GET") return jsonRes(deps.getTeamState());
  if (pathname === "/api/team/activity" && req.method === "GET") {
    try {
      let events: unknown[] = [];
      if (existsSync(deps.teamEventsFile)) {
        const lines = readFileSync(deps.teamEventsFile, "utf-8").trim().split("\n").filter(Boolean);
        events = lines.slice(-100).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
      }
      return jsonRes({ events });
    } catch (err) {
      return jsonRes({ error: String(err) }, 500);
    }
  }
  if (pathname === "/api/team/invite" && req.method === "POST") return handleInvite(req, url, deps);
  return handleClaimAndWebhook(req, pathname, deps);
}
