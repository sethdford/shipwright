import { CORS_HEADERS } from "../middleware/constants.js";
import { buildDashboardAgentCard, loadModelRoiSummary } from "../services/frontier.js";
import { parseWindowDays } from "../services/quality-sources.js";

/**
 * Frontier read-only endpoints:
 * - GET /.well-known/agent.json — Linux Foundation / Google A2A 0.2.0 Agent Card
 * - GET /api/roi?days=N         — Per-model ROI, cost per merged PR, and risk attribution
 */
export function handleFrontierRoute(
  req: Request,
  url: URL,
  env: { home: string; version?: string },
): Response | null {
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
