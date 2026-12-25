import type { DaemonEvent } from "../types/index.js";

/** A rate is null while no run has ended: nothing was measured yet. */
export interface FactoryEconomics {
  readonly cost_per_pr: number;
  readonly first_pass_yield_pct: number | null;
  readonly rework_rate_pct: number | null;
  readonly autonomy_rate_pct: number | null;
  readonly total_cost_usd: number;
  readonly shipped_prs: number;
  readonly rework_runs: number;
  readonly dora_rework_grade: string;
}

function gradeRework(pct: number, total: number): string {
  if (total === 0) return "N/A";
  if (pct <= 5) return "Elite";
  if (pct <= 15) return "High";
  if (pct <= 30) return "Medium";
  return "Low";
}

function countReworkRuns(events: readonly DaemonEvent[], total: number): number {
  const issuesWithRework = new Set<string | number>();
  for (const e of events) {
    if (
      e.type === "pipeline.self_heal" ||
      e.type === "compound.cycle" ||
      (e.type === "pipeline.completed" && Number(e.self_heal_cycles ?? 0) > 0)
    ) {
      issuesWithRework.add(e.issue ?? e.ts);
    }
  }
  return Math.min(total, issuesWithRework.size);
}

/** How many runs a person answered, corrected or stopped, or had to look at before they went on. */
function runsWithPerson(events: readonly DaemonEvent[]): number {
  const helped = events.filter(
    (e) => e.type === "stage.gate_waiting" || e.type === "pipeline.human_message" || e.type === "intervention"
      || (e.type === "daemon.reap" && e.result === "rejected"),
  );
  return new Set(helped.map((e) => e.issue || e.run_id || e.ts)).size;
}

const share = (part: number, whole: number): number | null =>
  whole > 0 ? Math.round((Math.min(whole, Math.max(0, part)) / whole) * 1000) / 10 : null;

/** What the runs of these events cost: each cost record, or what a run says at its end. */
function spendOf(events: readonly DaemonEvent[]): number {
  const usd = (type: string) =>
    events.filter((e) => e.type === type).reduce((sum, e) => sum + (Number(e.cost_usd ?? 0) || 0), 0);
  return usd("cost.record") || usd("pipeline.completed");
}

/** Computes DORA 5th metric (Rework Rate) + DX Core 4 / Uber factory economics from the events. */
export function computeFactoryEconomics(events: readonly DaemonEvent[]): FactoryEconomics {
  const completed = events.filter((e) => e.type === "pipeline.completed");
  const shipped = completed.filter((e) => e.result === "success").length;
  const total = completed.length;
  const reworkRuns = countReworkRuns(events, total);
  const rework = share(reworkRuns, total);
  const spawns = events.filter((e) => e.type === "daemon.spawn").length;
  const started = Math.max(total, spawns);
  const spend = spendOf(events);
  return {
    cost_per_pr: shipped > 0 ? Math.round((spend / shipped) * 100) / 100 : 0,
    first_pass_yield_pct: share(shipped - reworkRuns, total),
    rework_rate_pct: rework,
    autonomy_rate_pct: total > 0 ? share(started - runsWithPerson(events), started) : null,
    total_cost_usd: Math.round(spend * 100) / 100,
    shipped_prs: shipped,
    rework_runs: reworkRuns,
    dora_rework_grade: gradeRework(rework ?? 0, total),
  };
}

/** Normalizes budget.json into UI-expected fields while retaining raw keys. */
export function normalizeBudgetView(
  raw: Record<string, unknown>,
  spentToday: number,
): Record<string, unknown> {
  const dailyLimit = Number(raw.daily_budget_usd ?? raw.daily_limit ?? 0);
  const remaining = dailyLimit > 0 ? Math.max(0, Math.round((dailyLimit - spentToday) * 100) / 100) : 0;
  return {
    ...raw,
    daily_limit: dailyLimit,
    daily_budget_usd: dailyLimit,
    spent_today: Math.round(spentToday * 100) / 100,
    remaining,
    enabled: raw.enabled === true || dailyLimit > 0,
  };
}


/** Normalizes /api/costs/breakdown to satisfy both snake_case UI and camelCase legacy callers. */
export function buildCostBreakdownResponse(input: {
  byStage: Record<string, number>;
  byModel: Record<string, number>;
  byIssue: Record<string, number>;
  total: number;
  dailyBudget: number;
  spentToday: number;
  economics: FactoryEconomics;
}) {
  const byIssueList = Object.entries(input.byIssue)
    .map(([issue, cost]) => ({ issue: Number(issue) || issue, cost: Number(cost) || 0 }))
    .sort((a, b) => b.cost - a.cost);
  return {
    by_stage: input.byStage,
    by_model: input.byModel,
    by_issue: byIssueList,
    budget: input.dailyBudget,
    spent: input.spentToday,
    total: input.total,
    cost_per_pr: input.economics.cost_per_pr,
    byStage: input.byStage,
    byModel: input.byModel,
    byIssue: input.byIssue,
  };
}

/** Normalizes /api/metrics/dora-trend into sparkline series arrays + legacy weeks. */
export function buildDoraTrendResponse(
  weeks: ReadonlyArray<{
    week: string;
    grades: Record<string, { value: number; grade: string }>;
  }>,
) {
  const deploy_freq = weeks.map((w, i) => ({ x: i, value: w.grades.deploy_freq?.value ?? 0, week: w.week }));
  const lead_time = weeks.map((w, i) => ({ x: i, value: w.grades.lead_time?.value ?? 0, week: w.week }));
  const cfr = weeks.map((w, i) => ({ x: i, value: w.grades.cfr?.value ?? 0, week: w.week }));
  const mttr = weeks.map((w, i) => ({ x: i, value: w.grades.mttr?.value ?? 0, week: w.week }));
  const rework_rate = weeks.map((w, i) => ({ x: i, value: w.grades.rework_rate?.value ?? 0, week: w.week }));
  return { deploy_freq, lead_time, cfr, mttr, rework_rate, weeks };
}

/** Normalizes /api/metrics/stage-performance items with both snake_case and camelCase keys. */
export function buildStagePerfResponse(
  stages: ReadonlyArray<{
    name: string;
    avgDuration: number;
    minDuration: number;
    maxDuration: number;
    count: number;
    cost: number;
    trend: number | string;
  }>,
) {
  return {
    stages: stages.map((s) => ({
      ...s,
      stage: s.name,
      avg_s: s.avgDuration,
      min_s: s.minDuration,
      max_s: s.maxDuration,
      trend_pct: typeof s.trend === "number" ? s.trend : s.trend === "up" ? 12 : s.trend === "down" ? -12 : 0,
    })),
  };
}

/** Normalizes /api/metrics/capacity to expose numeric rate & queue_clear_hours alongside legacy fields. */
export function buildCapacityResponse(input: {
  queueDepth: number;
  currentRate: number;
  estimatedClearTime: string;
}) {
  const hours =
    input.currentRate > 0 ? Math.round((input.queueDepth / input.currentRate) * 10) / 10 : 0;
  return {
    rate: input.currentRate,
    queue_clear_hours: hours,
    queue_depth: input.queueDepth,
    queueDepth: input.queueDepth,
    currentRate: input.currentRate,
    estimatedClearTime: input.estimatedClearTime,
  };
}

/** Enriches queue detail items with human-readable triage reasons & estimates. */
export function enrichQueueItem(item: Record<string, unknown>): Record<string, unknown> {
  const score = Number(item.score ?? 0);
  const priority = Number(item.priority ?? 0);
  const complexity = Number(item.complexity ?? 0);
  const reasons: string[] = [];
  if (priority >= 20) reasons.push("High priority label");
  if (complexity >= 15) reasons.push("Low complexity quick-win");
  if (Number(item.dependency ?? 0) > 0) reasons.push("Unblocks downstream work");
  if (Number(item.age ?? 0) >= 10) reasons.push("Aging in backlog");
  return {
    ...item,
    triage_reason:
      (typeof item.triage_reason === "string" && item.triage_reason) ||
      (reasons.length > 0 ? reasons.join(" · ") : `Composite score ${score}`),
    complexity_estimate:
      typeof item.complexity_estimate === "string"
        ? item.complexity_estimate
        : complexity >= 15
          ? "S"
          : complexity >= 8
            ? "M"
            : "L",
    labels: Array.isArray(item.labels) ? item.labels : [],
    age_hours: Number(item.age_hours ?? item.age ?? 0),
  };
}

/** Rejects non-http(s), loopback, link-local, and RFC1918 private IPs to prevent webhook SSRF. */
export function validateWebhookUrl(rawUrl: string): { ok: true; url: string } | { ok: false; error: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, error: "Invalid webhook URL format" };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, error: "Webhook URL must use https:// or http://" };
  }
  const host = parsed.hostname.toLowerCase();
  const blocked =
    host === "localhost" ||
    host === "::1" ||
    host === "[::1]" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^0\./.test(host) ||
    /^\[?(?:fe80|fc|fd)/i.test(host);
  if (blocked) {
    return { ok: false, error: "Webhook URL cannot target loopback or private network addresses" };
  }
  return { ok: true, url: parsed.toString() };
}
