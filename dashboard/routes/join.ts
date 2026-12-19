import { CORS_HEADERS } from "../middleware/constants.js";
import {
  issueWorkerCredential,
  redeemJoinToken,
  SlidingWindowRateLimiter,
  type WorkerCredentialRecord,
} from "../services/auth-flow.js";
import {
  generateJoinScript,
  joinCommand,
  teamJoinCommand,
  validateDashboardUrl,
} from "../services/join-scripts.js";

export { generateJoinScript, joinCommand, teamJoinCommand, validateDashboardUrl };

export const JOIN_TOKEN_HEADER = "X-Shipwright-Join-Token";
export const INVITE_TOKEN_HEADER = "X-Shipwright-Invite-Token";

export type JoinTokenRecord = Record<string, unknown> & {
  token: string;
  used?: boolean;
};

export interface JoinRouteDeps {
  loadJoinTokens(): JoinTokenRecord[];
  saveJoinTokens(tokens: JoinTokenRecord[]): void;
  saveWorkerCredential?(record: WorkerCredentialRecord): void;
  lookupInvite(token: string): { expires_at: string } | undefined;
  inviteRateLimiter?: SlidingWindowRateLimiter;
  now?: () => number;
  dashboardUrl: string;
}

const JSON_HEADERS = { "Content-Type": "application/json", ...CORS_HEADERS };
const SENSITIVE = { "Referrer-Policy": "no-referrer", "Cache-Control": "no-store" };
const DEFAULT_INVITE_LIMITER = new SlidingWindowRateLimiter(30, 60_000);
const RETIRED_MESSAGE =
  "join and invite tokens are no longer accepted in URLs; upgrade shipwright and use the new join command";

const jsonSensitive = (payload: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(payload), { status, headers: { ...JSON_HEADERS, ...SENSITIVE, ...extra } });

const plainSensitive = (body: string, status = 200) =>
  new Response(body, { status, headers: { "Content-Type": "text/plain", ...SENSITIVE, ...CORS_HEADERS } });

/** The token header value, or "" when absent. Query strings and the path are never read. */
export function tokenFromHeader(req: Request, name: string): string {
  return (req.headers.get(name) || "").trim();
}

export function handleJoinRoutes(req: Request, pathname: string, deps: JoinRouteDeps): Response | null {
  if (pathname === "/api/join" && req.method === "POST") return redeemJoinScript(req, deps);
  if (pathname.startsWith("/api/join/")) return retired("text/plain");
  if (pathname === "/api/team/invite/verify" && req.method === "POST") return verifyInvite(req, deps);
  if (pathname.startsWith("/api/team/invite/")) return retired("application/json");
  return null;
}

function enrollWorker(
  tokens: JoinTokenRecord[],
  entry: Record<string, unknown>,
  safeUrl: string,
  nowIso: string,
  wantsJson: boolean,
  deps: JoinRouteDeps,
): Response {
  const maxWorkers = (entry.max_workers as number) || 4;
  const label = typeof entry.label === "string" ? entry.label : "";
  const { credential, record } = issueWorkerCredential(label, maxWorkers, nowIso);
  entry.worker_id = record.id;
  deps.saveWorkerCredential?.(record);
  deps.saveJoinTokens(tokens);
  if (wantsJson) {
    return jsonSensitive(
      { worker_id: record.id, worker_token: credential, dashboard_url: safeUrl, max_workers: maxWorkers },
      201,
    );
  }
  return plainSensitive(generateJoinScript(safeUrl, maxWorkers, credential, record.id));
}

function redeemJoinScript(req: Request, deps: JoinRouteDeps): Response {
  const safeUrl = validateDashboardUrl(deps.dashboardUrl);
  if (!safeUrl) return jsonSensitive({ error: "invalid dashboard host" }, 400);
  const token = tokenFromHeader(req, JOIN_TOKEN_HEADER);
  if (!token) return jsonSensitive({ error: `missing ${JOIN_TOKEN_HEADER} header` }, 401);
  const wantsJson = (req.headers.get("accept") || "").toLowerCase().includes("application/json");
  try {
    const tokens = deps.loadJoinTokens();
    const nowIso = new Date((deps.now ?? Date.now)()).toISOString();
    const redeemed = redeemJoinToken(tokens, token, nowIso);
    if (!redeemed.ok) {
      return wantsJson
        ? jsonSensitive({ error: "Invalid, expired or already-used join token" }, 410)
        : plainSensitive("#!/usr/bin/env bash\necho 'ERROR: Invalid, expired or already-used join token'\nexit 1\n", 410);
    }
    return enrollWorker(tokens, redeemed.entry, safeUrl, nowIso, wantsJson, deps);
  } catch {
    return wantsJson
      ? jsonSensitive({ error: "dashboard could not enroll worker" }, 500)
      : plainSensitive("#!/usr/bin/env bash\necho 'ERROR: dashboard could not issue the join script'\nexit 1\n", 500);
  }
}

function rateLimitKey(req: Request): string {
  const fwd = (req.headers.get("x-forwarded-for") || "").split(",")[0]?.trim();
  return fwd || req.headers.get("x-real-ip") || "local";
}

function verifyInvite(req: Request, deps: JoinRouteDeps): Response {
  const safeUrl = validateDashboardUrl(deps.dashboardUrl);
  if (!safeUrl) return jsonSensitive({ valid: false, error: "invalid dashboard host" }, 400);
  const limiter = deps.inviteRateLimiter ?? DEFAULT_INVITE_LIMITER;
  if (!limiter.allow(rateLimitKey(req), (deps.now ?? Date.now)())) {
    return jsonSensitive({ valid: false, error: "Too many verification attempts" }, 429, { "Retry-After": "60" });
  }
  const token = tokenFromHeader(req, INVITE_TOKEN_HEADER);
  if (!token) return jsonSensitive({ valid: false, error: `missing ${INVITE_TOKEN_HEADER} header` }, 400);
  const entry = deps.lookupInvite(token);
  if (!entry) return jsonSensitive({ valid: false, error: "Invalid or expired token" }, 404);
  return jsonSensitive({ valid: true, dashboard_url: safeUrl, team_name: "shipwright", expires_at: entry.expires_at });
}

function retired(contentType: string): Response {
  const body =
    contentType === "text/plain"
      ? `#!/usr/bin/env bash\necho 'ERROR: ${RETIRED_MESSAGE}'\nexit 1\n`
      : JSON.stringify({ valid: false, error: RETIRED_MESSAGE });
  return new Response(body, { status: 410, headers: { "Content-Type": contentType, ...SENSITIVE, ...CORS_HEADERS } });
}
