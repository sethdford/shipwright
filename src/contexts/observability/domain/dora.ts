/** Pure DORA, DX, and AI performance metrics domain logic for `shipwright dora` (F1 pure). */

import { err, ok, type Result } from "../../../shared/kernel/result";

export type DoraBand = "Elite" | "High" | "Medium" | "Low" | "Unknown";
export type DoraMetricKey = "lead_time" | "deploy_frequency" | "cfr" | "mttr" | "rework_rate";
export type TrendArrow = "↑" | "↓" | "→";

export interface DoraEvent {
  readonly type: string;
  readonly tsEpoch: number;
  readonly result?: string;
  /** How far the run came, e.g. `merged` or `pr_open` (ADR-0055). */
  readonly outcome?: string;
  readonly durationS?: number;
  readonly issueId?: string;
  readonly iterationNum?: number;
  readonly inputTokens?: number;
  readonly cachedTokens?: number;
  readonly costUsd?: number;
  readonly amountUsd?: number;
  readonly selfHealCycles?: number;
  readonly model?: string;
  readonly stage?: string;
  readonly mutationScorePct?: number;
}

export interface DoraPeriodMetrics {
  readonly deployFreq: number;
  readonly cycleTimeHours: number;
  readonly cfr: number;
  readonly mttrHours: number;
  readonly reworkRate: number;
  readonly total: number;
}

export interface DxMetrics {
  readonly ftpRate: number;
  /** Null while no build loop has said how many iterations it took. */
  readonly avgIterations: number | null;
  readonly costPerIssue: number;
  readonly totalRuns: number;
}

/** Each number is null while nothing has been measured. */
export interface AiMetrics {
  /** The share of the input tokens that the model had read before. */
  readonly cacheHitRate: number | null;
  readonly cacheTotal: number;
  readonly predictionAccuracy: number | null;
  readonly totalPredictions: number;
  readonly modelRoutingSavings: number | null;
}

export type DoraRequest =
  | { readonly subcommand: "show" }
  | { readonly subcommand: "dx" }
  | { readonly subcommand: "ai" }
  | { readonly subcommand: "trends"; readonly days: number }
  | { readonly subcommand: "compare"; readonly currentDays: number; readonly previousDays: number }
  | { readonly subcommand: "export" };

export type ParseDoraResult =
  | { readonly ok: true; readonly kind: "help" }
  | { readonly ok: true; readonly kind: "run"; readonly request: DoraRequest }
  | { readonly ok: false; readonly error: string };

const floorDec = (n: number, decimals: number): number => {
  const factor = 10 ** decimals;
  return Math.floor(n * factor + 1e-9) / factor;
};

/** A missing value means 7. Anything but a whole number above 0 is refused, never replaced. */
function parseDays(raw: string | undefined): Result<number, string> {
  if (raw === undefined) return ok(7);
  const days = /^\d+$/.test(raw) ? Number(raw) : 0;
  if (Number.isSafeInteger(days) && days > 0) return ok(days);
  return err(`Invalid number of days: '${raw}' (must be a whole number, 1 or more)`);
}

function parseTrends(rawDays: string | undefined): ParseDoraResult {
  const days = parseDays(rawDays);
  if (!days.ok) return days;
  return { ok: true, kind: "run", request: { subcommand: "trends", days: days.value } };
}

function parseCompare(
  rawCurrent: string | undefined,
  rawPrevious: string | undefined,
): ParseDoraResult {
  const current = parseDays(rawCurrent);
  if (!current.ok) return current;
  const previous = parseDays(rawPrevious);
  if (!previous.ok) return previous;
  return {
    ok: true,
    kind: "run",
    request: { subcommand: "compare", currentDays: current.value, previousDays: previous.value },
  };
}

export function parseDoraArgs(args: readonly string[]): ParseDoraResult {
  const cmd = args[0] ?? "show";
  switch (cmd) {
    case "show":
      return { ok: true, kind: "run", request: { subcommand: "show" } };
    case "dx":
      return { ok: true, kind: "run", request: { subcommand: "dx" } };
    case "ai":
      return { ok: true, kind: "run", request: { subcommand: "ai" } };
    case "trends":
      return parseTrends(args[1]);
    case "compare":
      return parseCompare(args[1], args[2]);
    case "export":
      return { ok: true, kind: "run", request: { subcommand: "export" } };
    case "help":
    case "--help":
    case "-h":
      return { ok: true, kind: "help" };
    default:
      return { ok: false, error: `Unknown command: ${cmd}` };
  }
}

/** The worst value that still earns Elite, High and Medium. Anything worse is Low. */
const DORA_LIMITS: Readonly<Record<string, readonly [number, number, number]>> = {
  lead_time: [1, 7, 30],
  deploy_frequency: [7, 1, 0.3],
  cfr: [15, 30, 45],
  mttr: [1, 24, 168],
  rework_rate: [5, 15, 30],
};

export function classifyDoraBand(metric: DoraMetricKey | string, value: number): DoraBand {
  const limits = Object.hasOwn(DORA_LIMITS, metric) ? DORA_LIMITS[metric] : undefined;
  if (!limits) return "Unknown";
  const [elite, high, medium] = limits;
  const reaches = (limit: number) =>
    metric === "deploy_frequency" ? value >= limit : value <= limit;
  if (reaches(elite)) return "Elite";
  if (reaches(high)) return "High";
  return reaches(medium) ? "Medium" : "Low";
}

export function doraTrendArrow(
  current: number,
  previous: number,
  _metric: DoraMetricKey | string,
): TrendArrow {
  if (previous === 0) return "→";
  const pctChange = (current - previous) / previous;
  if (pctChange > 0.05) return "↑";
  if (pctChange < -0.05) return "↓";
  return "→";
}

function computeMttrSeconds(completed: readonly DoraEvent[]): number {
  const sorted = [...completed].sort((a, b) => a.tsEpoch - b.tsEpoch);
  const recoveries: number[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i];
    if (cur?.result !== "failure" || !cur.tsEpoch) continue;
    const next = sorted.slice(i + 1).find((e) => e.result === "success" && e.tsEpoch > 0);
    if (next) recoveries.push(next.tsEpoch - cur.tsEpoch);
  }
  if (recoveries.length === 0) return 0;
  return Math.floor(recoveries.reduce((sum, v) => sum + v, 0) / recoveries.length);
}

export function computeDoraWindow(
  events: readonly DoraEvent[],
  nowEpochSec: number,
  windowDays = 7,
  offsetDays = 0,
): DoraPeriodMetrics {
  const windowEnd = nowEpochSec - offsetDays * 86_400;
  const windowStart = windowEnd - windowDays * 86_400;
  const inWindow = events.filter((e) => e.tsEpoch >= windowStart && e.tsEpoch < windowEnd);
  const completed = inWindow.filter((e) => e.type === "pipeline.completed");
  const total = completed.length;
  const successes = completed.filter((e) => e.result === "success");
  const failures = completed.filter((e) => e.result === "failure");
  const deployFreq = total > 0 ? (successes.length * 7) / windowDays : 0;
  const durations = successes.map((e) => e.durationS ?? 0).sort((a, b) => a - b);
  const medianDurationS =
    durations.length > 0 ? (durations[Math.floor(durations.length / 2)] ?? 0) : 0;
  const cfr = total > 0 ? (failures.length / total) * 100 : 0;
  const mttrS = computeMttrSeconds(completed);
  const reworked = completed.filter((e) => (e.selfHealCycles ?? 0) > 0).length;
  const reworkRate = total > 0 ? (reworked / total) * 100 : 0;
  return {
    deployFreq: floorDec(deployFreq, 2),
    cycleTimeHours: medianDurationS / 3600,
    cfr: floorDec(cfr, 1),
    mttrHours: mttrS / 3600,
    reworkRate: floorDec(reworkRate, 1),
    total,
  };
}

/** How many iterations a build takes. The older log had one event for each, with another name. */
function avgIterationsOf(events: readonly DoraEvent[]): number | null {
  const took = events
    .filter((e) => /^(?:loop\.(?:completed|ended)|build\.iteration)$/.test(e.type))
    .flatMap((e) => (e.iterationNum ? [e.iterationNum] : []));
  if (took.length === 0) return null;
  return floorDec(took.reduce((sum, n) => sum + n, 0) / took.length, 2);
}

export function computeDxMetrics(events: readonly DoraEvent[]): DxMetrics {
  const completed = events.filter((e) => e.type === "pipeline.completed");
  const totalRuns = completed.length;
  const tried = new Set<string>();
  const singlePass = completed.filter((e) => {
    const again = e.issueId !== undefined && tried.has(e.issueId);
    if (e.issueId !== undefined) tried.add(e.issueId);
    return e.result === "success" && !again && !e.selfHealCycles;
  }).length;
  const ftpRate = totalRuns > 0 ? (singlePass / totalRuns) * 100 : 0;
  const totalCost = completed.reduce((s, e) => s + (e.costUsd ?? 0), 0);
  const costPerIssue = totalRuns > 0 ? totalCost / totalRuns : 0;
  return {
    ftpRate: floorDec(ftpRate, 1),
    avgIterations: avgIterationsOf(events),
    costPerIssue: floorDec(costPerIssue, 2),
    totalRuns,
  };
}

const sumOf = (events: readonly DoraEvent[], of: (e: DoraEvent) => number | undefined) =>
  events.reduce((sum, e) => sum + (of(e) ?? 0), 0);

export function computeAiMetrics(events: readonly DoraEvent[]): AiMetrics {
  const measured = events.filter((e) => e.type === "loop.context_efficiency");
  const input = sumOf(measured, (e) => e.inputTokens);
  const cached = sumOf(measured, (e) => e.cachedTokens);
  const predictions = events.filter((e) => e.type === "intelligence.prediction");
  const accurate = predictions.filter((e) => e.result === "accurate").length;
  const savings = events.filter((e) => e.type === "cost.savings");
  return {
    cacheHitRate: input > 0 ? floorDec((cached / input) * 100, 1) : null,
    cacheTotal: input,
    predictionAccuracy:
      predictions.length > 0 ? floorDec((accurate / predictions.length) * 100, 1) : null,
    totalPredictions: predictions.length,
    modelRoutingSavings:
      savings.length > 0
        ? floorDec(
            sumOf(savings, (e) => e.amountUsd),
            2,
          )
        : null,
  };
}
