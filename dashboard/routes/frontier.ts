import { CORS_HEADERS } from "../middleware/constants.js";
import { dispatchA2ARpc } from "../services/a2a-tasks.js";
import { buildDashboardAgentCard, loadModelRoiSummary } from "../services/frontier.js";
import { parseWindowDays } from "../services/quality-sources.js";

/**
 * Frontier endpoints:
 * - GET  /.well-known/agent.json — Linux Foundation / Google A2A v1.0.0 Signed Agent Card
 * - POST /a2a                    — A2A v1.0 JSON-RPC 2.0 Task Lifecycle (tasks/send, tasks/get, tasks/cancel)
 * - GET  /api/roi?days=N         — Per-model ROI, cost per merged PR, and risk attribution
 */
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
    const { status, payload } = dispatchA2ARpc(body, {
      home: env.home,
      origin: url.origin,
      version: env.version,
    });
    return new Response(JSON.stringify(payload), {
      status,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS_HEADERS },
    });
  }
  if (req.method !== "GET") return null;
  if (url.pathname === "/.well-known/agent.json") {
    const card = buildDashboardAgentCard(url.origin, env.version);
    return new Response(JSON.stringify(card, null, 2), {
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS_HEADERS },
    });
  }
  if (url.pathname === "/api/roi") {
    const summary = loadModelRoiSummary(env.home, parseWindowDays(url.searchParams.get("days")));
    return new Response(JSON.stringify(summary), {
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS_HEADERS },
    });
  }
  return null;
}
