import { CORS_HEADERS } from "../middleware/constants.js";
import {
  buildCostBreakdownResponse,
  buildDoraTrendResponse,
  computeFactoryEconomics,
  enrichQueueItem,
} from "../services/metrics-transforms.js";
import type { DaemonEvent } from "../types/index.js";

export interface TelemetryDbConn {
  query(sql: string): { get(): unknown };
}

export interface TelemetryDeps {
  readEvents: () => DaemonEvent[];
  readDaemonState: () => Record<string, unknown> | null;
  getCostInfo: () => { daily_budget: number; today_spent: number };
  modelPricing: Record<string, { input: number; output: number }>;
  calculateDoraGrades: (events: DaemonEvent[], days: number) => unknown;
  dbQueryEvents: (since: number, limit: number) => unknown[];
  dbQueryJobs: (status?: string) => unknown[];
  dbQueryCostsToday: () => Record<string, unknown>;
  dbQueryHeartbeats: () => unknown[];
  getDb: () => TelemetryDbConn | null;
}

function jsonRes(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}

function eventCost(e: DaemonEvent, pricing: Record<string, { input: number; output: number }>): number {
  const direct = (e.cost_usd as number) || 0;
  if (direct) return direct;
  const inp = (e.input_tokens as number) || 0;
  const out = (e.output_tokens as number) || 0;
  const model = ((e.model as string) || "sonnet").toLowerCase();
  const rate = pricing[model] || pricing["sonnet"] || { input: 3, output: 15 };
  return (inp / 1_000_000) * rate.input + (out / 1_000_000) * rate.output;
}

function handleDbRoutes(pathname: string, url: URL, deps: TelemetryDeps): Response | null {
  if (pathname === "/api/db/events") {
    const since = parseInt(url.searchParams.get("since") || "0", 10);
    const limit = Math.min(parseInt(url.searchParams.get("limit") || "200", 10), 10000);
    const events = deps.dbQueryEvents(since, limit);
    return jsonRes({ events, source: events.length > 0 ? "sqlite" : "none" });
  }
  if (pathname === "/api/db/jobs") {
    const jobs = deps.dbQueryJobs(url.searchParams.get("status") || undefined);
    return jsonRes({ jobs, source: jobs.length > 0 ? "sqlite" : "none" });
  }
  if (pathname === "/api/db/costs/today") return jsonRes({ ...deps.dbQueryCostsToday(), source: "sqlite" });
  if (pathname === "/api/db/heartbeats") {
    const heartbeats = deps.dbQueryHeartbeats();
    return jsonRes({ heartbeats, source: heartbeats.length > 0 ? "sqlite" : "none" });
  }
  if (pathname === "/api/db/health") {
    const conn = deps.getDb();
    if (!conn) return jsonRes({ available: false });
    try {
      const version = conn.query("SELECT MAX(version) as v FROM _schema").get() as { v: number } | null;
      const wal = conn.query("PRAGMA journal_mode").get() as { journal_mode: string } | null;
      const ev = conn.query("SELECT COUNT(*) as c FROM events").get() as { c: number } | null;
      const runs = conn.query("SELECT COUNT(*) as c FROM pipeline_runs").get() as { c: number } | null;
      const costs = conn.query("SELECT COUNT(*) as c FROM cost_entries").get() as { c: number } | null;
      return jsonRes({
        available: true,
        schema_version: version?.v || 0,
        wal_mode: wal?.journal_mode || "unknown",
        events: ev?.c || 0,
        runs: runs?.c || 0,
        costs: costs?.c || 0,
      });
    } catch {
      return jsonRes({ available: false, error: "query failed" });
    }
  }
  return null;
}

function handleQueueDetailed(deps: TelemetryDeps): Response {
  const daemonState = deps.readDaemonState();
  const events = deps.readEvents();
  const queued = daemonState ? ((daemonState.queued as Array<number | Record<string, unknown>>) || []) : [];
  const triageMap: Record<number, Record<string, unknown>> = {};
  for (const e of events) {
    if (e.type === "daemon.triage" && e.issue) {
      triageMap[e.issue] = {
        complexity: e.complexity, impact: e.impact, priority: e.priority,
        age: e.age, dependency: e.dependency, memory: e.memory, score: e.score,
      };
    }
  }
  const queue = queued.map((q) => {
    const issue = typeof q === "number" ? q : (q.issue as number) || 0;
    const title = typeof q === "number" ? "" : (q.title as string) || "";
    const score = typeof q === "number" ? 0 : (q.score as number) || 0;
    return enrichQueueItem({ ...(typeof q === "object" && q ? q : {}), issue, title, score, ...(triageMap[issue] || {}) });
  });
  return jsonRes({ queue });
}

function handleCostBreakdown(url: URL, deps: TelemetryDeps): Response {
  const period = parseInt(url.searchParams.get("period") || "7", 10);
  const events = deps.readEvents();
  const cutoff = Math.floor(Date.now() / 1000) - period * 86400;
  const byStage: Record<string, number> = {};
  const byModel: Record<string, number> = {};
  const byIssue: Record<string, number> = {};
  let total = 0;
  for (const e of events) {
    if ((e.ts_epoch || 0) < cutoff || (e.type !== "pipeline.cost" && e.type !== "cost.record")) continue;
    const cost = eventCost(e, deps.modelPricing);
    if (cost <= 0) continue;
    total += cost;
    const stage = (e.stage as string) || "unknown";
    const model = (e.model as string) || "unknown";
    byStage[stage] = (byStage[stage] || 0) + cost;
    byModel[model] = (byModel[model] || 0) + cost;
    if (e.issue) byIssue[String(e.issue)] = (byIssue[String(e.issue)] || 0) + cost;
  }
  const roundMap = (m: Record<string, number>) => {
    for (const k of Object.keys(m)) m[k] = Math.round(m[k] * 100) / 100;
  };
  roundMap(byStage);
  roundMap(byModel);
  roundMap(byIssue);
  const costInfo = deps.getCostInfo();
  return jsonRes(buildCostBreakdownResponse({
    byStage, byModel, byIssue,
    total: Math.round(total * 100) / 100,
    dailyBudget: costInfo.daily_budget,
    spentToday: costInfo.today_spent,
    economics: computeFactoryEconomics(events, total || costInfo.today_spent),
  }));
}

function handleCostTrend(url: URL, deps: TelemetryDeps): Response {
  const period = parseInt(url.searchParams.get("period") || "30", 10);
  const now = Math.floor(Date.now() / 1000);
  const cutoff = now - period * 86400;
  const dailyMap: Record<string, number> = {};
  for (let i = period - 1; i >= 0; i--) {
    dailyMap[new Date((now - i * 86400) * 1000).toISOString().split("T")[0]] = 0;
  }
  for (const e of deps.readEvents()) {
    if ((e.ts_epoch || 0) < cutoff || (e.type !== "pipeline.cost" && e.type !== "cost.record")) continue;
    const cost = eventCost(e, deps.modelPricing);
    const key = (e.ts || "").split("T")[0];
    if (cost > 0 && key in dailyMap) dailyMap[key] += cost;
  }
  const daily = Object.entries(dailyMap)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, cost]) => ({ date, cost: Math.round(cost * 100) / 100 }));
  return jsonRes({ points: daily, daily });
}

function handleContextEfficiency(url: URL, deps: TelemetryDeps): Response {
  const period = parseInt(url.searchParams.get("period") || "7", 10);
  const cutoff = Math.floor(Date.now() / 1000) - period * 86400;
  let totalUtil = 0; let totalRatio = 0; let totalRaw = 0; let totalTrimmed = 0; let trimEvents = 0; let count = 0;
  for (const e of deps.readEvents()) {
    if ((e.ts_epoch || 0) < cutoff || e.type !== "loop.context_efficiency") continue;
    const ratio = parseFloat(String(e.trim_ratio || 0));
    totalUtil += parseFloat(String(e.budget_utilization || 0));
    totalRatio += ratio;
    totalRaw += parseInt(String(e.raw_prompt_chars || 0), 10);
    totalTrimmed += parseInt(String(e.trimmed_prompt_chars || 0), 10);
    if (ratio > 0) trimEvents++;
    count++;
  }
  return jsonRes({
    avg_utilization: count > 0 ? Math.round((totalUtil / count) * 10) / 10 : 0,
    avg_trim_ratio: count > 0 ? Math.round((totalRatio / count) * 10) / 10 : 0,
    total_raw_chars: totalRaw,
    total_trimmed_chars: totalTrimmed,
    total_discarded_chars: totalRaw - totalTrimmed,
    trim_events: trimEvents,
    total_iterations: count,
  });
}

function handleDoraTrend(url: URL, deps: TelemetryDeps): Response {
  const period = parseInt(url.searchParams.get("period") || "30", 10);
  const events = deps.readEvents();
  const now = Math.floor(Date.now() / 1000);
  const weeks: Array<{ week: string; grades: unknown }> = [];
  for (let i = Math.ceil(period / 7) - 1; i >= 0; i--) {
    const weekEnd = now - i * 7 * 86400;
    const weekStart = weekEnd - 7 * 86400;
    const weekEvents = events.filter((e) => (e.ts_epoch || 0) >= weekStart && (e.ts_epoch || 0) < weekEnd);
    weeks.push({ week: new Date(weekEnd * 1000).toISOString().split("T")[0], grades: deps.calculateDoraGrades(weekEvents, 7) });
  }
  return jsonRes(buildDoraTrendResponse(
    weeks as unknown as Array<{ week: string; grades: Record<string, { value: number; grade: string }> }>,
  ));
}

export function handleTelemetryRoute(pathname: string, url: URL, deps: TelemetryDeps): Response | null {
  const dbRes = handleDbRoutes(pathname, url, deps);
  if (dbRes) return dbRes;
  if (pathname === "/api/queue/detailed") return handleQueueDetailed(deps);
  if (pathname === "/api/costs/breakdown") return handleCostBreakdown(url, deps);
  if (pathname === "/api/costs/trend") return handleCostTrend(url, deps);
  if (pathname === "/api/context-efficiency") return handleContextEfficiency(url, deps);
  if (pathname === "/api/metrics/dora-trend") return handleDoraTrend(url, deps);
  return null;
}
