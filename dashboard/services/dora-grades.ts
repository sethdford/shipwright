import type { IssueRef } from "./issue-ref.js";
import { computeFactoryEconomics } from "./metrics-transforms.js";

export type DoraGrade = "Elite" | "High" | "Medium" | "Low" | "N/A";

export interface DoraMetricSummary {
  value: number;
  unit: string;
  grade: DoraGrade;
}

export interface DoraGradesSummary {
  deploy_freq: DoraMetricSummary;
  lead_time: DoraMetricSummary;
  cfr: DoraMetricSummary;
  mttr: DoraMetricSummary;
  rework_rate: DoraMetricSummary;
}

export interface DoraEventLike {
  ts: string;
  type: string;
  ts_epoch?: number;
  issue?: IssueRef;
  result?: string;
  [key: string]: unknown;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function gradeHours(avg: number, count: number): DoraGrade {
  if (count === 0) return "N/A";
  if (avg < 1) return "Elite";
  if (avg < 24) return "High";
  return avg < 168 ? "Medium" : "Low";
}

function collectDoraSamples(recent: DoraEventLike[]) {
  let completed = 0;
  let failed = 0;
  const leadTimes: number[] = [];
  const recoveryTimes: number[] = [];
  const startEpochs: Record<IssueRef, number> = {};
  const failureEpochs: Record<IssueRef, number> = {};
  for (const e of recent) {
    const epoch = e.ts_epoch || 0;
    if (e.type === "pipeline.started" && e.issue) startEpochs[e.issue] = epoch;
    if (e.type !== "pipeline.completed") continue;
    if (e.result === "success") {
      completed++;
      if (e.issue) {
        const s = startEpochs[e.issue];
        if (s && epoch > s) leadTimes.push((epoch - s) / 3600);
        const f = failureEpochs[e.issue];
        if (f && epoch > f) {
          recoveryTimes.push((epoch - f) / 3600);
          delete failureEpochs[e.issue];
        }
      }
    } else {
      failed++;
      if (e.issue) failureEpochs[e.issue] = epoch;
    }
  }
  return { completed, failed, leadTimes, recoveryTimes };
}

export function computeDoraGrades(events: DoraEventLike[], periodDays: number): DoraGradesSummary {
  const cutoff = Math.floor(Date.now() / 1000) - periodDays * 86400;
  const recent = events.filter((e) => (e.ts_epoch || 0) >= cutoff);
  const { completed, failed, leadTimes, recoveryTimes } = collectDoraSamples(recent);
  const total = completed + failed;
  const deploysPerDay = periodDays > 0 ? round2(completed / periodDays) : 0;
  const deployGrade: DoraGrade =
    total === 0 ? "N/A" : deploysPerDay >= 1 ? "Elite" : deploysPerDay >= 1 / 7 ? "High" : deploysPerDay >= 1 / 30 ? "Medium" : "Low";
  const avgLead = leadTimes.length > 0 ? round2(leadTimes.reduce((a, b) => a + b, 0) / leadTimes.length) : 0;
  const cfr = total > 0 ? Math.round((failed / total) * 10000) / 100 : 0;
  const cfrGrade: DoraGrade = total === 0 ? "N/A" : cfr < 5 ? "Elite" : cfr < 10 ? "High" : cfr < 15 ? "Medium" : "Low";
  const avgMttr = recoveryTimes.length > 0 ? round2(recoveryTimes.reduce((a, b) => a + b, 0) / recoveryTimes.length) : 0;
  const mttrGrade: DoraGrade =
    total === 0 ? "N/A" : recoveryTimes.length === 0 ? (failed === 0 ? "Elite" : "N/A") : gradeHours(avgMttr, recoveryTimes.length);
  const econ = computeFactoryEconomics(recent);
  return {
    deploy_freq: { value: deploysPerDay, unit: "per day", grade: deployGrade },
    lead_time: { value: avgLead, unit: "hours", grade: gradeHours(avgLead, leadTimes.length) },
    cfr: { value: cfr, unit: "%", grade: cfrGrade },
    mttr: { value: avgMttr, unit: "hours", grade: mttrGrade },
    rework_rate: { value: econ.rework_rate_pct ?? 0, unit: "%", grade: econ.dora_rework_grade as DoraGrade },
  };
}
