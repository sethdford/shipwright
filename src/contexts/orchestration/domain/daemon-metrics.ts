import { type DoraGrade, gradeOf } from "./dora-grade";

export { type DoraGrade, type DoraMetric, doraGrade } from "./dora-grade";

export interface DaemonEvent {
  readonly type: string;
  readonly ts?: string;
  readonly tsEpoch?: number;
  readonly result?: string;
  readonly durationS?: number;
  readonly stage?: string;
  readonly issue?: string | number;
  readonly cycle?: number;
  readonly passed?: boolean | string;
  /** How often the run had to repair its own work after a failed stage. */
  readonly selfHealCycles?: number;
}

export interface StageTiming {
  readonly stage: string;
  readonly avg: number;
}

export interface DaemonMetricsReport {
  readonly period: string;
  readonly dora: {
    readonly deploy_frequency: {
      readonly value: number;
      readonly unit: "PRs/week";
      readonly grade: DoraGrade;
    };
    readonly cycle_time: {
      readonly median_s: number;
      readonly p95_s: number;
      readonly grade: DoraGrade;
    };
    readonly change_failure_rate: { readonly pct: number; readonly grade: DoraGrade };
    readonly mttr: { readonly avg_s: number; readonly grade: DoraGrade };
  };
  readonly effectiveness: {
    readonly first_pass_pct: number;
    readonly avg_compound_cycles: number;
  };
  readonly throughput: {
    readonly issues_processed: number;
    readonly pipelines_completed: number;
    readonly successes: number;
    readonly failures: number;
  };
  readonly autonomy: {
    readonly daemon_spawns: number;
    readonly autonomy_pct: number;
    readonly daemon_reaps: number;
    readonly daemon_success: number;
  };
  readonly patrol: {
    readonly patrols_run: number;
    readonly findings: number;
    readonly issues_created: number;
    readonly auto_resolved: number;
  };
  readonly stage_timings: readonly StageTiming[];
  readonly first_pass_success: number;
  readonly first_pass_total: number;
}

export interface DegradationPolicy {
  readonly window: number;
  readonly cfrThreshold: number;
  readonly successThreshold: number;
}

export interface DegradationAlert {
  readonly alerts: string;
  readonly cfrPct: number;
  readonly successPct: number;
}

export function formatDuration(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m ${s % 60}s`;
  if (s >= 60) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${s}s`;
}

function eventEpochSec(e: DaemonEvent): number | null {
  if (typeof e.tsEpoch === "number" && Number.isFinite(e.tsEpoch)) return e.tsEpoch;
  if (typeof e.ts === "string") {
    const ms = Date.parse(e.ts);
    if (Number.isFinite(ms)) return Math.floor(ms / 1000);
  }
  return null;
}

function computeMttr(completed: readonly DaemonEvent[]): number {
  const sorted = [...completed].sort((a, b) => (eventEpochSec(a) ?? 0) - (eventEpochSec(b) ?? 0));
  const gaps: number[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i];
    if (cur?.result !== "failure") continue;
    const t0 = eventEpochSec(cur);
    if (t0 === null) continue;
    const next = sorted.slice(i + 1).find((e) => e.result === "success");
    const t1 = next ? eventEpochSec(next) : null;
    if (t1 !== null && t1 >= t0) gaps.push(t1 - t0);
  }
  if (gaps.length === 0) return 0;
  return Math.floor(gaps.reduce((sum, g) => sum + g, 0) / gaps.length);
}

function computeStageTimings(events: readonly DaemonEvent[]): StageTiming[] {
  const buckets = new Map<string, number[]>();
  for (const e of events) {
    if (e.type !== "stage.completed" || !e.stage || typeof e.durationS !== "number") continue;
    const list = buckets.get(e.stage) ?? [];
    list.push(e.durationS);
    buckets.set(e.stage, list);
  }
  return [...buckets.entries()]
    .map(([stage, durs]) => ({
      stage,
      avg: Math.floor(durs.reduce((a, b) => a + b, 0) / durs.length),
    }))
    .sort((a, b) => b.avg - a.avg);
}

/**
 * The rounds that each issue took. Bash runs wrote one event for each round; a run of today says at
 * its end how often it had to repair itself, and a later run of the same issue is one more round.
 */
function roundsOf(events: readonly DaemonEvent[]): readonly DaemonEvent[] {
  const written = events.filter((e) => e.type === "compound.cycle");
  const soFar = new Map<string, number>();
  const counted = events.flatMap((e) => {
    if (e.type !== "pipeline.completed" || e.selfHealCycles === undefined) return [];
    const issue = String(e.issue ?? "");
    const first = (soFar.get(issue) ?? 0) + 1;
    const last = first + e.selfHealCycles;
    soFar.set(issue, last);
    const passed = e.result === "success";
    if (last === first) return [{ ...e, cycle: first, passed }];
    return [
      { ...e, cycle: first, passed: false },
      { ...e, cycle: last, passed },
    ];
  });
  return [...written, ...counted];
}

function computeCompoundStats(events: readonly DaemonEvent[]) {
  const cycles = roundsOf(events);
  const firstPass = cycles.filter((e) => e.cycle === 1);
  const firstPassSuccess = firstPass.filter((e) => e.passed === true || e.passed === "true").length;
  const firstPassPct =
    firstPass.length > 0 ? Math.round((firstPassSuccess / firstPass.length) * 100) : 0;
  const maxByIssue = new Map<string, number>();
  for (const c of cycles) {
    const key = String(c.issue ?? "");
    const cur = c.cycle ?? 0;
    if (cur > (maxByIssue.get(key) ?? 0)) maxByIssue.set(key, cur);
  }
  const avg =
    maxByIssue.size > 0
      ? Math.floor(([...maxByIssue.values()].reduce((a, b) => a + b, 0) / maxByIssue.size) * 10) /
        10
      : 0;
  return { firstPassPct, avgCycles: avg, firstPassSuccess, firstPassTotal: firstPass.length };
}

function computePatrolStats(events: readonly DaemonEvent[]) {
  const patrolsRun = events.filter((e) => e.type === "patrol.completed").length;
  const findings = events.filter((e) => e.type === "patrol.finding").length;
  const created = events.filter((e) => e.type === "patrol.issue_created");
  const reapedOk = new Set(
    events
      .filter((e) => e.type === "daemon.reap" && e.result === "success" && e.issue !== undefined)
      .map((e) => String(e.issue)),
  );
  const autoResolved = created.filter(
    (e) => e.issue !== undefined && reapedOk.has(String(e.issue)),
  ).length;
  return {
    patrols_run: patrolsRun,
    findings,
    issues_created: created.length,
    auto_resolved: autoResolved,
  };
}

const round1 = (n: number): number => Math.round(n * 10) / 10;

function computeDoraKeys(completed: readonly DaemonEvent[], periodDays: number) {
  const successes = completed.filter((e) => e.result === "success");
  const failures = completed.filter((e) => e.result === "failure");
  const deployFreq = periodDays > 0 ? round1(successes.length / (periodDays / 7)) : 0;
  const durs = successes
    .map((e) => e.durationS ?? 0)
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b);
  const medianS = durs.length > 0 ? (durs[Math.floor(durs.length / 2)] ?? 0) : 0;
  const p95S = durs.length > 0 ? (durs[Math.floor((durs.length * 95) / 100)] ?? 0) : 0;
  const cfrPct = completed.length > 0 ? round1((failures.length / completed.length) * 100) : 0;
  const mttrS = computeMttr(completed);
  return {
    successes: successes.length,
    failures: failures.length,
    dora: {
      deploy_frequency: {
        value: deployFreq,
        unit: "PRs/week" as const,
        grade: gradeOf("deploy_freq", deployFreq, completed.length),
      },
      cycle_time: {
        median_s: medianS,
        p95_s: p95S,
        grade: gradeOf("cycle_time", medianS, successes.length),
      },
      change_failure_rate: { pct: cfrPct, grade: gradeOf("cfr", cfrPct, completed.length) },
      mttr: { avg_s: mttrS, grade: gradeOf("mttr", mttrS, mttrS) },
    },
  };
}

function computeAutonomyStats(events: readonly DaemonEvent[]) {
  const spawns = events.filter((e) => e.type === "daemon.spawn").length;
  // A pipeline that waits for a person has no result yet.
  const reaps = events.filter((e) => e.type === "daemon.reap" && e.result !== "waiting");
  const reapOk = reaps.filter((e) => e.result === "success").length;
  const autonomyPct = reaps.length > 0 ? round1((reapOk / reaps.length) * 100) : 0;
  return {
    daemon_spawns: spawns,
    autonomy_pct: autonomyPct,
    daemon_reaps: reaps.length,
    daemon_success: reapOk,
  };
}

/** Computes the complete DORA & DX metrics report for events within `periodDays`. */
export function computeDaemonMetrics(
  events: readonly DaemonEvent[],
  periodDays: number,
  nowEpochSec: number,
): DaemonMetricsReport | null {
  const cutoff = nowEpochSec - periodDays * 86400;
  const inPeriod = events.filter((e) => {
    const t = eventEpochSec(e);
    return t !== null && t >= cutoff;
  });
  if (inPeriod.length === 0) return null;
  const completed = inPeriod.filter((e) => e.type === "pipeline.completed");
  const { dora, successes, failures } = computeDoraKeys(completed, periodDays);
  const compound = computeCompoundStats(inPeriod);
  const issuesProcessed = new Set(
    inPeriod
      .filter((e) => /^(?:pipeline\.(?:started|completed)|daemon\.spawn)$/.test(e.type))
      .filter((e) => e.issue !== undefined)
      .map((e) => String(e.issue)),
  ).size;
  return {
    period: `${periodDays}d`,
    dora,
    effectiveness: {
      first_pass_pct: compound.firstPassPct,
      avg_compound_cycles: compound.avgCycles,
    },
    throughput: {
      issues_processed: issuesProcessed,
      pipelines_completed: completed.length,
      successes,
      failures,
    },
    autonomy: computeAutonomyStats(inPeriod),
    patrol: computePatrolStats(inPeriod),
    stage_timings: computeStageTimings(inPeriod),
    first_pass_success: compound.firstPassSuccess,
    first_pass_total: compound.firstPassTotal,
  };
}

/** Formats the JSON contract expected by `shipwright daemon metrics --json` and dashboards. */
export function toMetricsJsonPayload(report: DaemonMetricsReport): Record<string, unknown> {
  return {
    period: report.period,
    dora: report.dora,
    effectiveness: report.effectiveness,
    throughput: report.throughput,
    autonomy: {
      daemon_spawns: report.autonomy.daemon_spawns,
      autonomy_pct: report.autonomy.autonomy_pct,
    },
    patrol: report.patrol,
  };
}

/** Evaluates rolling-window pipeline degradation alerts (CFR and success rate). */
export function evaluateDegradation(
  events: readonly DaemonEvent[],
  policy: DegradationPolicy,
): DegradationAlert | null {
  const recent = events.filter((e) => e.type === "pipeline.completed").slice(-policy.window);
  if (recent.length < policy.window) return null;
  const failures = recent.filter((e) => e.result === "failure").length;
  const successes = recent.filter((e) => e.result === "success").length;
  const cfrPct = Math.floor((failures * 100) / recent.length);
  const successPct = Math.floor((successes * 100) / recent.length);
  const parts: string[] = [];
  if (cfrPct > policy.cfrThreshold) {
    parts.push(`CFR ${cfrPct}% exceeds threshold ${policy.cfrThreshold}%`);
  }
  if (successPct < policy.successThreshold) {
    parts.push(`Success rate ${successPct}% below threshold ${policy.successThreshold}%`);
  }
  return parts.length > 0 ? { alerts: parts.join("; "), cfrPct, successPct } : null;
}
