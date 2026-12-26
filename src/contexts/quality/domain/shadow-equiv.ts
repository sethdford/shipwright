/**
 * Moonshot 7 (ADR-0073): Live Production Traffic Shadowing & Differential Equivalence Prover.
 *
 * Rejects NaN/negative latencies, enforces minSamples >= 1, catches baselineP99=0 regressions,
 * binds p99 & violations into reportDigest, and validates SMT-LIB2 refactor expressions.
 */
import { sha256Hex } from "../../../shared/kernel/sha256";
import { isSafeSmtExpr } from "./verified-extract";

export type SqlPlanKind = "index_scan" | "index_only_scan" | "seq_scan" | "nested_loop";

export interface ShadowSample {
  readonly requestId: string;
  readonly route: string;
  readonly baselineStatus: number;
  readonly candidateStatus: number;
  readonly baselineBodyCanonical: string;
  readonly candidateBodyCanonical: string;
  readonly baselineLatencyMs: number;
  readonly candidateLatencyMs: number;
  readonly baselineSqlPlan?: SqlPlanKind;
  readonly candidateSqlPlan?: SqlPlanKind;
}

export interface ShadowEquivPolicy {
  readonly maxLatencyRegressionPct: number;
  readonly forbidSeqScanRegression: boolean;
  readonly minSamples: number;
}

export interface ShadowEquivReport {
  readonly schema: "shadow-equiv-report-1";
  readonly equivalent: boolean;
  readonly sampleCount: number;
  readonly statusMismatches: number;
  readonly bodyMismatches: number;
  readonly sqlPlanRegressions: number;
  readonly baselineP99Ms: number;
  readonly candidateP99Ms: number;
  readonly violations: readonly string[];
  readonly reportDigest: string;
}

const VALID_SMT_IDENT = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

function percentile99(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.99) - 1);
  return sorted[Math.max(0, idx)] ?? 0;
}

function checkLatencyRegression(
  baseP99: number,
  candP99: number,
  policy: ShadowEquivPolicy,
  violations: string[],
): void {
  if (!Number.isFinite(policy.maxLatencyRegressionPct) || policy.maxLatencyRegressionPct < 0) {
    violations.push("Invalid policy.maxLatencyRegressionPct");
    return;
  }
  if (baseP99 === 0 && candP99 > 0) {
    violations.push(`p99 latency regressed from 0ms -> ${candP99}ms`);
    return;
  }
  if (baseP99 > 0) {
    const pct = ((candP99 - baseP99) / baseP99) * 100;
    if (pct > policy.maxLatencyRegressionPct) {
      violations.push(
        `p99 latency regressed by ${pct.toFixed(1)}% (${baseP99}ms -> ${candP99}ms, limit ${policy.maxLatencyRegressionPct}%)`,
      );
    }
  }
}

function checkOneSample(
  s: ShadowSample,
  forbidSeq: boolean,
  counts: { statusMismatches: number; bodyMismatches: number; sqlPlanRegressions: number },
  violations: string[],
): void {
  const badLat =
    !Number.isFinite(s.baselineLatencyMs) ||
    s.baselineLatencyMs < 0 ||
    !Number.isFinite(s.candidateLatencyMs) ||
    s.candidateLatencyMs < 0;
  if (badLat) violations.push(`req ${s.requestId}: non-finite or negative latency`);
  if (s.baselineStatus !== s.candidateStatus) {
    counts.statusMismatches++;
    violations.push(
      `req ${s.requestId} (${s.route}): status ${s.baselineStatus} -> ${s.candidateStatus}`,
    );
  }
  if (s.baselineBodyCanonical !== s.candidateBodyCanonical) {
    counts.bodyMismatches++;
    violations.push(`req ${s.requestId} (${s.route}): response body diverged`);
  }
  if (
    forbidSeq &&
    s.baselineSqlPlan &&
    s.baselineSqlPlan !== "seq_scan" &&
    s.candidateSqlPlan === "seq_scan"
  ) {
    counts.sqlPlanRegressions++;
    violations.push(
      `req ${s.requestId} (${s.route}): SQL plan regressed ${s.baselineSqlPlan} -> seq_scan`,
    );
  }
}

export function evaluateShadowTraffic(
  samples: readonly ShadowSample[],
  policy: ShadowEquivPolicy,
): ShadowEquivReport {
  const violations: string[] = [];
  if (!Number.isInteger(policy.minSamples) || policy.minSamples < 1) {
    violations.push("policy.minSamples must be an integer >= 1");
  } else if (samples.length < policy.minSamples) {
    violations.push(`Insufficient shadow samples: ${samples.length} < ${policy.minSamples}`);
  }
  const counts = { statusMismatches: 0, bodyMismatches: 0, sqlPlanRegressions: 0 };
  for (const s of samples) checkOneSample(s, policy.forbidSeqScanRegression, counts, violations);
  const validLat = (n: number) => Number.isFinite(n) && n >= 0;
  const baselineP99Ms = percentile99(samples.map((s) => s.baselineLatencyMs).filter(validLat));
  const candidateP99Ms = percentile99(samples.map((s) => s.candidateLatencyMs).filter(validLat));
  checkLatencyRegression(baselineP99Ms, candidateP99Ms, policy, violations);
  const equivalent = violations.length === 0;
  return {
    schema: "shadow-equiv-report-1",
    equivalent,
    sampleCount: samples.length,
    ...counts,
    baselineP99Ms,
    candidateP99Ms,
    violations,
    reportDigest: sha256Hex(
      JSON.stringify([
        equivalent,
        samples.length,
        counts,
        baselineP99Ms,
        candidateP99Ms,
        violations,
      ]),
    ),
  };
}

export function compileRefactorEquivalenceSmt2(
  paramNames: readonly string[],
  baselineExpr: string,
  candidateExpr: string,
  preconditions: readonly string[] = [],
): string {
  for (const n of paramNames) {
    if (!VALID_SMT_IDENT.test(n)) throw new Error(`Invalid SMT parameter name: ${n}`);
  }
  if (!isSafeSmtExpr(baselineExpr) || !isSafeSmtExpr(candidateExpr)) {
    throw new Error("Unsafe SMT-LIB2 expression in refactor equivalence check");
  }
  for (const p of preconditions) {
    if (!isSafeSmtExpr(p)) throw new Error(`Unsafe SMT-LIB2 precondition: ${p}`);
  }
  return [
    "; Moonshot 7: Differential Observational Equivalence Proof (UNSAT => observationally identical)",
    "(set-logic QF_LIA)",
    ...paramNames.map((n) => `(declare-const ${n} Int)`),
    ...preconditions.map((p) => `(assert ${p})`),
    `(assert (distinct ${baselineExpr} ${candidateExpr}))`,
    "(check-sat)",
  ].join("\n");
}
