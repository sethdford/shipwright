import { CORS_HEADERS } from "../middleware/constants.js";
import { buildCapacityResponse, buildStagePerfResponse } from "../services/metrics-transforms.js";

export interface AnalyticsEvent {
  type?: string;
  ts?: string;
  ts_epoch?: number;
  stage?: string;
  duration_s?: number;
  cost_usd?: unknown;
  result?: string;
}

export interface AnalyticsDeps {
  readEvents: () => AnalyticsEvent[];
  readDaemonState: () => Record<string, unknown> | null;
}

function jsonRes(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}

function buildFailureHeatmap(events: AnalyticsEvent[]) {
  const heatmap: Record<string, Record<string, number>> = {};
  for (const e of events) {
    if (e.type !== "stage.failed") continue;
    const stage = e.stage || "unknown";
    const date = (e.ts || "").split("T")[0];
    if (!date) continue;
    heatmap[stage] ??= {};
    heatmap[stage][date] = (heatmap[stage][date] || 0) + 1;
  }
  return { heatmap };
}

function buildStagePerformance(events: AnalyticsEvent[], period: number) {
  const now = Math.floor(Date.now() / 1000);
  const cutoff = now - period * 86400;
  const halfCutoff = now - Math.floor(period / 2) * 86400;
  const data: Record<string, { d: number[]; c: number[]; f: number[]; s: number[] }> = {};
  for (const e of events) {
    if ((e.ts_epoch || 0) < cutoff || e.type !== "stage.completed" || !e.stage) continue;
    if (!data[e.stage]) data[e.stage] = { d: [], c: [], f: [], s: [] };
    const slot = data[e.stage];
    const dur = e.duration_s || 0;
    slot.d.push(dur);
    ((e.ts_epoch || 0) < halfCutoff ? slot.f : slot.s).push(dur);
    const cost = (e.cost_usd as number) || 0;
    if (cost > 0) slot.c.push(cost);
  }
  const avg = (xs: number[], fb = 0) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : fb);
  const stages = Object.entries(data).map(([name, x]) => {
    const mean = avg(x.d);
    const fAvg = avg(x.f, mean);
    const sAvg = avg(x.s, mean);
    const trend = fAvg > 0 ? Math.round(((sAvg - fAvg) / fAvg) * 100) : 0;
    return {
      name,
      avgDuration: Math.round(mean),
      minDuration: Math.min(...x.d),
      maxDuration: Math.max(...x.d),
      count: x.d.length,
      cost: Math.round(x.c.reduce((a, b) => a + b, 0) * 100) / 100,
      trend,
    };
  });
  return buildStagePerfResponse(stages);
}

function buildBottlenecks(events: AnalyticsEvent[]) {
  const cutoff = Math.floor(Date.now() / 1000) - 7 * 86400;
  const stageDurs: Record<string, number[]> = {};
  for (const e of events) {
    if ((e.ts_epoch || 0) < cutoff || e.type !== "stage.completed" || !e.stage) continue;
    if (!stageDurs[e.stage]) stageDurs[e.stage] = [];
    stageDurs[e.stage].push(e.duration_s || 0);
  }
  const bottlenecks = Object.entries(stageDurs)
    .map(([stage, d]) => ({ stage, avgDuration: Math.round(d.reduce((a, b) => a + b, 0) / d.length), count: d.length }))
    .sort((a, b) => b.avgDuration - a.avgDuration)
    .slice(0, 5)
    .map((b) => ({
      stage: b.stage,
      avgDuration: b.avgDuration,
      impact: b.avgDuration > 600 ? "high" : b.avgDuration > 300 ? "medium" : "low",
      suggestion:
        b.avgDuration > 600
          ? `${b.stage} averages ${Math.round(b.avgDuration / 60)}min — consider parallelization or caching`
          : b.avgDuration > 300
            ? `${b.stage} is moderately slow — review for optimization opportunities`
            : `${b.stage} is performing well`,
    }));
  return { bottlenecks };
}

function buildThroughputTrend(events: AnalyticsEvent[], period: number) {
  const now = Math.floor(Date.now() / 1000);
  const cutoff = now - period * 86400;
  const dailyMap: Record<string, number> = {};
  for (let i = period - 1; i >= 0; i--) {
    dailyMap[new Date((now - i * 86400) * 1000).toISOString().split("T")[0]] = 0;
  }
  for (const e of events) {
    if ((e.ts_epoch || 0) < cutoff || e.type !== "pipeline.completed" || e.result !== "success") continue;
    const key = (e.ts || "").split("T")[0];
    if (key in dailyMap) dailyMap[key]++;
  }
  const daily = Object.entries(dailyMap)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, count]) => ({ date, throughput: Math.round((count / 24) * 100) / 100 }));
  return { points: daily, daily };
}

function buildCapacity(events: AnalyticsEvent[], daemonState: Record<string, unknown> | null) {
  const queued = daemonState ? ((daemonState.queued as unknown[]) || []).length : 0;
  const oneDayAgo = Math.floor(Date.now() / 1000) - 86400;
  const done24h = events.filter(
    (e) => e.type === "pipeline.completed" && e.result === "success" && (e.ts_epoch || 0) >= oneDayAgo,
  ).length;
  const currentRate = Math.round((done24h / 24) * 100) / 100;
  const estimatedClearTime = currentRate > 0 ? `${Math.round(queued / currentRate)}h` : queued > 0 ? "unknown" : "0h";
  return buildCapacityResponse({ queueDepth: queued, currentRate, estimatedClearTime });
}

export function handleAnalyticsMetricsRoute(pathname: string, url: URL, deps: AnalyticsDeps): Response | null {
  if (pathname === "/api/metrics/failure-heatmap") return jsonRes(buildFailureHeatmap(deps.readEvents()));
  if (pathname === "/api/metrics/stage-performance") {
    return jsonRes(buildStagePerformance(deps.readEvents(), parseInt(url.searchParams.get("period") || "7", 10)));
  }
  if (pathname === "/api/metrics/bottlenecks") return jsonRes(buildBottlenecks(deps.readEvents()));
  if (pathname === "/api/metrics/throughput-trend") {
    return jsonRes(buildThroughputTrend(deps.readEvents(), parseInt(url.searchParams.get("period") || "30", 10)));
  }
  if (pathname === "/api/metrics/capacity") return jsonRes(buildCapacity(deps.readEvents(), deps.readDaemonState()));
  return null;
}
