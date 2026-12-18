import { CORS_HEADERS } from "../middleware/constants.js";
import { dispatchA2ARpc } from "../services/a2a-tasks.js";
import { buildDashboardAgentCard, loadModelRoiSummary } from "../services/frontier.js";
import { loadFrontierControlSummary } from "../services/frontier-control.js";
import { parseWindowDays } from "../services/quality-sources.js";

/**
 * Frontier endpoints:
 * - GET  /.well-known/agent.json — Linux Foundation / Google A2A v1.0.0 Signed Agent Card
 * - POST /a2a                    — A2A v1.0 JSON-RPC 2.0 Task Lifecycle (tasks/send, tasks/get, tasks/cancel)
 * - GET  /api/roi?days=N         — Per-model ROI, cost per merged PR, and risk attribution
 * - GET  /api/frontier/summary   — Unified P0-P4 Frontier Control Plane summary
 */
function jsonResponse(payload: unknown, status = 200, pretty = false): Response {
  const body = pretty ? JSON.stringify(payload, null, 2) : JSON.stringify(payload);
  return new Response(body, {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS_HEADERS },
  });
}

export async function handleFrontierRoute(
  req: Request,
  url: URL,
  env: { home: string; version?: string },
): Promise<Response | null> {
  if (req.method === "POST" && url.pathname === "/a2a") {
    let body: unknown = null;
    try {
      body = await req.json();
    } catch {
      body = null;
    }
    const { status, payload } = dispatchA2ARpc(body, { home: env.home, origin: url.origin, version: env.version });
    return jsonResponse(payload, status);
  }
  if (req.method !== "GET") return null;
  if (url.pathname === "/.well-known/agent.json") {
    return jsonResponse(buildDashboardAgentCard(url.origin, env.version), 200, true);
  }
  if (url.pathname === "/api/roi") {
    return jsonResponse(loadModelRoiSummary(env.home, parseWindowDays(url.searchParams.get("days"))));
  }
  if (url.pathname === "/api/frontier/summary") {
    return jsonResponse(loadFrontierControlSummary(env.home, url.origin, env.version));
  }
  return null;
}
