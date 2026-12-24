import { join } from "node:path";
import { CORS_HEADERS } from "../middleware/constants.js";
import { createA2AStreamResponse, dispatchA2ARpc } from "../services/a2a-tasks.js";
import { loadAutonomyV5Scorecard, loadBeyondFrontierV6Scorecard } from "../services/autonomy-scorecard.js";
import { eventLogPath, readEventLog } from "../services/event-log.js";
import { buildDashboardAgentCard, loadModelRoiSummary } from "../services/frontier.js";
import { loadFrontierControlSummary } from "../services/frontier-control.js";
import { loadFrontierScorecard } from "../services/frontier-versions.js";
import { ingestGitHubWebhook } from "../services/github-webhook-ingest.js";
import {
  createTraceStreamResponse,
  listHitlActions,
  recordHitlAction,
  validateHitlRequest,
} from "../services/hitl-control.js";
import { evaluateCanarySlo, ingestOtlpTraces } from "../services/otlp-ingest.js";
import { describeDurabilityBackend } from "../services/postgres-durability-reader.js";
import { parseWindowDays } from "../services/quality-sources.js";
import { listSreIncidents, triggerSreIncident } from "../services/sre-triggers.js";
import { loadV7ZeroReviewScorecard } from "../services/v7-zero-review.js";
import type { DaemonEvent } from "../types/index.js";

export interface FrontierEnv {
  readonly home: string;
  readonly version?: string;
  readEvents?(): readonly DaemonEvent[];
}

const eventsOf = (env: FrontierEnv) => env.readEvents?.() ?? readEventLog(eventLogPath(env.home));

function jsonResponse(payload: unknown, status = 200, pretty = false): Response {
  const body = pretty ? JSON.stringify(payload, null, 2) : JSON.stringify(payload);
  return new Response(body, {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS_HEADERS },
  });
}

async function readJsonBody(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    return null;
  }
}

async function handleGitHubWebhookPost(req: Request, home: string): Promise<Response> {
  const res = ingestGitHubWebhook({
    home,
    rawBody: await req.text(),
    eventType: req.headers.get("x-github-event") ?? "",
    deliveryId: req.headers.get("x-github-delivery") ?? "",
    signature: req.headers.get("x-hub-signature-256") ?? "",
  });
  return jsonResponse(res.body, res.status);
}

async function handleFrontierPost(
  req: Request,
  url: URL,
  env: FrontierEnv,
): Promise<Response | null> {
  if (req.method !== "POST") return null;
  const { pathname } = url;
  if (pathname === "/a2a") {
    const body = await readJsonBody(req);
    if (body && typeof body === "object" && (body as { method?: unknown }).method === "tasks/sendSubscribe") {
      return createA2AStreamResponse(body, { readEvents: () => eventsOf(env), origin: url.origin, version: env.version }, CORS_HEADERS);
    }
    const { status, payload } = dispatchA2ARpc(body, { readEvents: () => eventsOf(env), origin: url.origin, version: env.version });
    return jsonResponse(payload, status);
  }
  if (pathname === "/api/frontier/hitl") {
    const parsed = validateHitlRequest(await readJsonBody(req));
    return parsed.ok ? jsonResponse(recordHitlAction(env.home, parsed), 201) : jsonResponse({ error: parsed.error }, 400);
  }
  if (pathname === "/api/otlp/v1/traces") {
    const slo = Number(url.searchParams.get("slo") ?? process.env.SHIPWRIGHT_CANARY_SLO_ERROR_PCT ?? 5) || 5;
    return jsonResponse(ingestOtlpTraces(env.home, await readJsonBody(req), slo), 202);
  }
  if (pathname === "/api/sre/trigger") return jsonResponse(triggerSreIncident(env.home, await readJsonBody(req)), 202);
  if (pathname === "/api/webhook/github") return handleGitHubWebhookPost(req, env.home);
  return null;
}

export async function handleFrontierRoute(
  req: Request,
  url: URL,
  env: FrontierEnv,
): Promise<Response | null> {
  const postRes = await handleFrontierPost(req, url, env);
  if (postRes) return postRes;
  if (req.method !== "GET") return null;
  const p = url.pathname;
  if (p === "/.well-known/agent.json") return jsonResponse(buildDashboardAgentCard(url.origin, env.version), 200, true);
  if (p === "/api/roi") return jsonResponse(loadModelRoiSummary(eventsOf(env), parseWindowDays(url.searchParams.get("days"))));
  if (p === "/api/frontier/summary") return jsonResponse(loadFrontierControlSummary(env.home, eventsOf(env), url.origin, env.version));
  if (p === "/api/frontier/autonomy-v5") return jsonResponse(loadAutonomyV5Scorecard(env.home));
  if (p === "/api/frontier/v6") return jsonResponse(loadBeyondFrontierV6Scorecard(env.home, eventsOf(env)));
  if (p === "/api/frontier/v7") return jsonResponse(loadV7ZeroReviewScorecard(env.home, env.version));
  if (p.startsWith("/api/frontier/v")) {
    const card = loadFrontierScorecard(p.slice("/api/frontier/".length), env.home, env.version);
    return card ? jsonResponse(card) : null;
  }
  if (p === "/api/frontier/hitl") return jsonResponse({ actions: listHitlActions(env.home) });
  if (p === "/api/frontier/trace-stream") return createTraceStreamResponse(env.home, eventsOf(env), url.searchParams.get("once") === "1", CORS_HEADERS);
  if (p === "/api/otlp/canary-status") {
    const slo = Number(url.searchParams.get("slo") ?? process.env.SHIPWRIGHT_CANARY_SLO_ERROR_PCT ?? 5) || 5;
    return jsonResponse(evaluateCanarySlo(env.home, slo));
  }
  if (p === "/api/sre/incidents") return jsonResponse({ incidents: listSreIncidents(env.home) });
  if (p === "/api/durability/backend") return jsonResponse(describeDurabilityBackend(join(env.home, ".shipwright", "durability.db")));
  return null;
}
