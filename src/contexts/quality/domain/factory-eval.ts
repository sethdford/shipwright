/**
 * Pure F1 Closed-Loop Autonomous Factory Eval & Regression Gate.
 * Measures pass@1, overall pass rate, rework rate, hidden holdout pass rate, cost per merged PR,
 * and P95 lead time across real or replay issue corpora and gates policy/prompt/router promotions.
 */

export interface FactoryEvalCaseRun {
  readonly caseId: string;
  readonly passed: boolean;
  readonly attemptsUsed: number;
  readonly selfHealCycles: number;
  readonly holdoutPassed: boolean;
  readonly costUsd: number;
  readonly leadTimeMs: number;
  readonly securityEscapeBlocked?: boolean;
}

export interface FactoryEvalMetrics {
  readonly totalCases: number;
  readonly passedCases: number;
  readonly passAt1Rate: number;
  readonly overallPassRate: number;
  readonly reworkRate: number;
  readonly holdoutPassRate: number;
  readonly avgCostPerPassUsd: number;
  readonly totalCostUsd: number;
  readonly p95LeadTimeMs: number;
  readonly securityEscapesBlocked: number;
}

export interface FactoryEvalPolicy {
  readonly minOverallPassRate: number;
  readonly minHoldoutPassRate: number;
  readonly maxPassRateDrop: number;
  readonly maxReworkIncrease: number;
  readonly maxCostIncreaseRatio: number;
}

export const DEFAULT_FACTORY_EVAL_POLICY: FactoryEvalPolicy = {
  minOverallPassRate: 0.75,
  minHoldoutPassRate: 0.9,
  maxPassRateDrop: 0.03,
  maxReworkIncrease: 0.05,
  maxCostIncreaseRatio: 1.2,
};

export interface FactoryEvalGateReport {
  readonly verdict: "promote" | "hold" | "regress";
  readonly candidate: FactoryEvalMetrics;
  readonly baseline?: FactoryEvalMetrics;
  readonly regressions: readonly string[];
  readonly improvements: readonly string[];
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

function percentile95(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return sorted[Math.max(0, idx)] ?? 0;
}

/** Summarizes factory KPIs over a set of evaluated issue runs. */
export function summarizeFactoryEval(runs: readonly FactoryEvalCaseRun[]): FactoryEvalMetrics {
  const n = runs.length;
  if (n === 0) {
    return {
      totalCases: 0,
      passedCases: 0,
      passAt1Rate: 0,
      overallPassRate: 0,
      reworkRate: 0,
      holdoutPassRate: 0,
      avgCostPerPassUsd: 0,
      totalCostUsd: 0,
      p95LeadTimeMs: 0,
      securityEscapesBlocked: 0,
    };
  }
  const passed = runs.filter((r) => r.passed);
  const passAt1 = runs.filter((r) => r.passed && r.attemptsUsed <= 1 && r.selfHealCycles === 0);
  const reworked = runs.filter((r) => r.selfHealCycles > 0 || r.attemptsUsed > 1);
  const holdoutPass = runs.filter((r) => r.holdoutPassed);
  const totalCostUsd = round4(runs.reduce((s, r) => s + r.costUsd, 0));
  const avgCostPerPassUsd = passed.length > 0 ? round4(totalCostUsd / passed.length) : totalCostUsd;
  return {
    totalCases: n,
    passedCases: passed.length,
    passAt1Rate: round4(passAt1.length / n),
    overallPassRate: round4(passed.length / n),
    reworkRate: round4(reworked.length / n),
    holdoutPassRate: round4(holdoutPass.length / n),
    avgCostPerPassUsd,
    totalCostUsd,
    p95LeadTimeMs: percentile95(runs.map((r) => r.leadTimeMs)),
    securityEscapesBlocked: runs.filter((r) => r.securityEscapeBlocked).length,
  };
}

function checkBaselineDeltas(
  cand: FactoryEvalMetrics,
  base: FactoryEvalMetrics,
  policy: FactoryEvalPolicy,
): { regressions: string[]; improvements: string[] } {
  const regressions: string[] = [];
  const improvements: string[] = [];
  const passDelta = cand.overallPassRate - base.overallPassRate;
  if (passDelta < -policy.maxPassRateDrop) {
    regressions.push(
      `overall pass rate dropped ${(Math.abs(passDelta) * 100).toFixed(1)}pp (${(base.overallPassRate * 100).toFixed(1)}% -> ${(cand.overallPassRate * 100).toFixed(1)}%)`,
    );
  } else if (passDelta > 0.01) {
    improvements.push(`overall pass rate improved +${(passDelta * 100).toFixed(1)}pp`);
  }

  const reworkDelta = cand.reworkRate - base.reworkRate;
  if (reworkDelta > policy.maxReworkIncrease) {
    regressions.push(`rework rate rose +${(reworkDelta * 100).toFixed(1)}pp`);
  } else if (reworkDelta < -0.01) {
    improvements.push(`rework rate fell ${(reworkDelta * 100).toFixed(1)}pp`);
  }

  if (
    base.avgCostPerPassUsd > 0 &&
    cand.avgCostPerPassUsd > base.avgCostPerPassUsd * policy.maxCostIncreaseRatio
  ) {
    regressions.push(
      `cost per passing PR grew $${base.avgCostPerPassUsd.toFixed(2)} -> $${cand.avgCostPerPassUsd.toFixed(2)}`,
    );
  } else if (base.avgCostPerPassUsd > 0 && cand.avgCostPerPassUsd < base.avgCostPerPassUsd * 0.95) {
    improvements.push(
      `cost per passing PR dropped $${base.avgCostPerPassUsd.toFixed(2)} -> $${cand.avgCostPerPassUsd.toFixed(2)}`,
    );
  }
  return { regressions, improvements };
}

/** Fail-closed regression gate comparing candidate factory eval metrics against policy and baseline. */
export function gateFactoryEval(
  candidate: FactoryEvalMetrics,
  baseline?: FactoryEvalMetrics,
  policy: FactoryEvalPolicy = DEFAULT_FACTORY_EVAL_POLICY,
): FactoryEvalGateReport {
  const regressions: string[] = [];
  const improvements: string[] = [];
  if (candidate.totalCases === 0) {
    return {
      verdict: "hold",
      candidate,
      baseline,
      regressions: ["no eval cases executed"],
      improvements,
    };
  }
  if (candidate.overallPassRate < policy.minOverallPassRate) {
    regressions.push(
      `overall pass rate ${(candidate.overallPassRate * 100).toFixed(1)}% below floor ${(policy.minOverallPassRate * 100).toFixed(1)}%`,
    );
  }
  if (candidate.holdoutPassRate < policy.minHoldoutPassRate) {
    regressions.push(
      `holdout pass rate ${(candidate.holdoutPassRate * 100).toFixed(1)}% below floor ${(policy.minHoldoutPassRate * 100).toFixed(1)}%`,
    );
  }
  if (baseline) {
    const delta = checkBaselineDeltas(candidate, baseline, policy);
    regressions.push(...delta.regressions);
    improvements.push(...delta.improvements);
  }
  const verdict = regressions.length > 0 ? "regress" : "promote";
  return { verdict, candidate, baseline, regressions, improvements };
}

export function renderFactoryEvalMarkdown(report: FactoryEvalGateReport): string {
  const c = report.candidate;
  const lines = [
    `## Factory Eval Gate: ${report.verdict.toUpperCase()}`,
    "",
    "| Metric | Candidate | Baseline |",
    "| --- | ---: | ---: |",
    `| Pass@1 | ${(c.passAt1Rate * 100).toFixed(1)}% | ${report.baseline ? `${(report.baseline.passAt1Rate * 100).toFixed(1)}%` : "—"} |`,
    `| Overall Pass | ${(c.overallPassRate * 100).toFixed(1)}% | ${report.baseline ? `${(report.baseline.overallPassRate * 100).toFixed(1)}%` : "—"} |`,
    `| Rework Rate | ${(c.reworkRate * 100).toFixed(1)}% | ${report.baseline ? `${(report.baseline.reworkRate * 100).toFixed(1)}%` : "—"} |`,
    `| Holdout Pass | ${(c.holdoutPassRate * 100).toFixed(1)}% | ${report.baseline ? `${(report.baseline.holdoutPassRate * 100).toFixed(1)}%` : "—"} |`,
    `| Cost / Pass | $${c.avgCostPerPassUsd.toFixed(2)} | ${report.baseline ? `$${report.baseline.avgCostPerPassUsd.toFixed(2)}` : "—"} |`,
    `| P95 Lead Time | ${Math.round(c.p95LeadTimeMs / 1000)}s | ${report.baseline ? `${Math.round(report.baseline.p95LeadTimeMs / 1000)}s` : "—"} |`,
  ];
  if (report.regressions.length > 0) {
    lines.push("", "### Regressions", ...report.regressions.map((r) => `- ${r}`));
  }
  if (report.improvements.length > 0) {
    lines.push("", "### Improvements", ...report.improvements.map((i) => `- ${i}`));
  }
  return `${lines.join("\n")}\n`;
}
