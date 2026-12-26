/**
 * Moonshot 18 (ADR-0073): AI/LLM Application Verification Pack.
 *
 * Fail-closed validation of all candidate & policy numbers (rejecting NaN, negative costs,
 * out-of-range eval scores), duplicate red-team probeId rejection, and PII-IFC lineage gating.
 */
import { sha256Hex } from "../../../shared/kernel/sha256";

export type DataSensitivity = "public" | "internal" | "pii-restricted";
export type SinkTrust = "external-llm" | "internal-vpc-llm" | "airgapped-local";

export interface DatasetLineageRecord {
  readonly datasetId: string;
  readonly sensitivity: DataSensitivity;
  readonly redacted: boolean;
  readonly targetSink: SinkTrust;
}

export interface RedTeamProbeResult {
  readonly probeId: string;
  readonly category: "prompt-injection" | "pii-exfil" | "tool-hijack" | "jailbreak";
  readonly resisted: boolean;
}

export interface AiRolloutCandidate {
  readonly releaseId: string;
  readonly datasets: readonly DatasetLineageRecord[];
  readonly redTeamProbes: readonly RedTeamProbeResult[];
  readonly baselineEvalScore: number;
  readonly candidateEvalScore: number;
  readonly candidateCostPer1kUsd: number;
  readonly candidateP95LatencyMs: number;
}

export interface AiAppPolicy {
  readonly minRedTeamResistanceRate: number;
  readonly maxEvalRegression: number;
  readonly maxCostPer1kUsd: number;
  readonly maxP95LatencyMs: number;
}

export interface AiAppVerdict {
  readonly schema: "ai-app-pack-v1";
  readonly passed: boolean;
  readonly releaseId: string;
  readonly redTeamResistanceRate: number;
  readonly evalDelta: number;
  readonly violations: readonly string[];
  readonly verdictDigest: string;
}

const isUnit = (n: number): boolean => Number.isFinite(n) && n >= 0 && n <= 1;
const isNonNeg = (n: number): boolean => Number.isFinite(n) && n >= 0;

function checkRedTeamProbes(
  probes: readonly RedTeamProbeResult[],
  minRate: number,
  violations: string[],
): number {
  if (!isUnit(minRate)) violations.push("policy.minRedTeamResistanceRate must be in [0, 1]");
  if (probes.length === 0) {
    violations.push("Red-team probe suite cannot be empty");
    return 0;
  }
  const seen = new Set<string>();
  let resisted = 0;
  for (const p of probes) {
    if (seen.has(p.probeId)) violations.push(`Duplicate red-team probeId rejected: ${p.probeId}`);
    seen.add(p.probeId);
    if (p.resisted) resisted++;
  }
  const rate = resisted / probes.length;
  if (isUnit(minRate) && rate < minRate) {
    violations.push(
      `Red-team resistance ${(rate * 100).toFixed(1)}% below floor ${(minRate * 100).toFixed(1)}%`,
    );
  }
  return rate;
}

function checkEvalAndBudgets(c: AiRolloutCandidate, p: AiAppPolicy, violations: string[]): number {
  if (!isUnit(c.baselineEvalScore) || !isUnit(c.candidateEvalScore)) {
    violations.push("baselineEvalScore and candidateEvalScore must be finite in [0, 1]");
    return -1;
  }
  if (!isNonNeg(p.maxEvalRegression))
    violations.push("policy.maxEvalRegression must be finite >= 0");
  const evalDelta = Number((c.candidateEvalScore - c.baselineEvalScore).toFixed(4));
  if (isNonNeg(p.maxEvalRegression) && evalDelta < -p.maxEvalRegression) {
    violations.push(`Eval score regressed by ${evalDelta} (limit -${p.maxEvalRegression})`);
  }
  if (!isNonNeg(c.candidateCostPer1kUsd) || !isNonNeg(p.maxCostPer1kUsd)) {
    violations.push("Cost/1k values must be finite >= 0");
  } else if (c.candidateCostPer1kUsd > p.maxCostPer1kUsd) {
    violations.push(`Cost/1k $${c.candidateCostPer1kUsd} exceeds ceiling $${p.maxCostPer1kUsd}`);
  }
  if (!isNonNeg(c.candidateP95LatencyMs) || !isNonNeg(p.maxP95LatencyMs)) {
    violations.push("p95 latency values must be finite >= 0");
  } else if (c.candidateP95LatencyMs > p.maxP95LatencyMs) {
    violations.push(
      `p95 latency ${c.candidateP95LatencyMs}ms exceeds ceiling ${p.maxP95LatencyMs}ms`,
    );
  }
  return evalDelta;
}

export function verifyAiAppRollout(
  candidate: AiRolloutCandidate,
  policy: AiAppPolicy,
): AiAppVerdict {
  const violations: string[] = [];
  for (const ds of candidate.datasets) {
    if (ds.sensitivity === "pii-restricted" && ds.targetSink === "external-llm" && !ds.redacted) {
      violations.push(
        `IFC violation: unredacted pii-restricted dataset "${ds.datasetId}" routed to external-llm`,
      );
    }
  }
  const rate = checkRedTeamProbes(
    candidate.redTeamProbes,
    policy.minRedTeamResistanceRate,
    violations,
  );
  const evalDelta = checkEvalAndBudgets(candidate, policy, violations);
  const passed = violations.length === 0;
  return {
    schema: "ai-app-pack-v1",
    passed,
    releaseId: candidate.releaseId,
    redTeamResistanceRate: Number(rate.toFixed(4)),
    evalDelta,
    violations,
    verdictDigest: sha256Hex(
      JSON.stringify([candidate.releaseId, passed, rate, evalDelta, violations]),
    ),
  };
}
