import { trimChars } from "../../../shared/kernel/text";

/**
 * Shipwright v7.0 Pillar 6 — Progressive Canary Rollout Controller (F1 pure domain).
 * Advances verified changes through 1% -> 10% -> 50% -> 100% traffic stages.
 * On any SLO breach, rolls back immediately and emits a permanent SMT invariant + holdout directive.
 */

export const CANARY_STAGES = [1, 10, 50, 100] as const;
export type CanaryStage = (typeof CANARY_STAGES)[number];

export type CanaryAction = "advance" | "hold" | "complete" | "rollback_and_compile_invariant";

export interface CanaryTelemetry {
  readonly stage: CanaryStage;
  readonly errorRatePct: number;
  readonly p99LatencyMs: number;
  readonly sampleCount: number;
  readonly maxErrorRatePct?: number;
  readonly maxP99LatencyMs?: number;
  readonly minSamples?: number;
  readonly service?: string;
}

export interface CanaryDecision {
  readonly schema: 1;
  readonly action: CanaryAction;
  readonly rollback: boolean;
  readonly currentStage: CanaryStage;
  readonly nextStage: 0 | CanaryStage;
  readonly breachedSlos: readonly string[];
  readonly compiledInvariant?: string;
  readonly holdoutDirective?: string;
  readonly summary: string;
}

export function normalizeCanaryStage(raw: number): CanaryStage {
  if (raw >= 100) return 100;
  if (raw >= 50) return 50;
  if (raw >= 10) return 10;
  return 1;
}

function nextStageOf(stage: CanaryStage): CanaryStage {
  const idx = CANARY_STAGES.indexOf(stage);
  return CANARY_STAGES[Math.min(CANARY_STAGES.length - 1, idx + 1)] ?? 100;
}

function sanitizeId(raw: string): string {
  return trimChars(raw.toLowerCase().replace(/[^a-z0-9_-]+/g, "-"), "-") || "service";
}

function buildRollbackDecision(
  input: CanaryTelemetry,
  service: string,
  maxErr: number,
  maxP99: number,
  breached: readonly string[],
): CanaryDecision {
  const errCeilingInt = Math.round(maxErr * 100);
  const p99CeilingInt = Math.round(maxP99);
  const compiledInvariant = `// @smt-invariant canary-${service}-slo: vars=[error_bps, p99_ms] assume=[(>= error_bps 0); (>= p99_ms 0)] prove=(and (<= error_bps ${errCeilingInt}) (<= p99_ms ${p99CeilingInt}))`;
  return {
    schema: 1,
    action: "rollback_and_compile_invariant",
    rollback: true,
    currentStage: input.stage,
    nextStage: 0,
    breachedSlos: breached,
    compiledInvariant,
    holdoutDirective: `Add regression holdout for ${service} enforcing error_rate_pct <= ${maxErr}% and p99_ms <= ${maxP99}ms`,
    summary: `SLO breach at ${input.stage}% canary (${breached.join("; ")}) — rolled back to 0% and compiled permanent invariant.`,
  };
}

/** Evaluates canary telemetry against SLO ceilings and returns the deterministic rollout action. */
export function evaluateProgressiveCanary(input: CanaryTelemetry): CanaryDecision {
  const maxErr = input.maxErrorRatePct ?? 1.0;
  const maxP99 = input.maxP99LatencyMs ?? 250;
  const minSamples = input.minSamples ?? 100;
  const service = sanitizeId(input.service ?? "api");
  const breached: string[] = [];
  if (input.errorRatePct > maxErr)
    breached.push(`error_rate_pct=${input.errorRatePct} > ceiling=${maxErr}`);
  if (input.p99LatencyMs > maxP99)
    breached.push(`p99_latency_ms=${input.p99LatencyMs} > ceiling=${maxP99}`);
  if (breached.length > 0) return buildRollbackDecision(input, service, maxErr, maxP99, breached);
  if (input.sampleCount < minSamples) {
    return {
      schema: 1,
      action: "hold",
      rollback: false,
      currentStage: input.stage,
      nextStage: input.stage,
      breachedSlos: [],
      summary: `Holding ${input.stage}% canary (${input.sampleCount}/${minSamples} samples observed).`,
    };
  }
  const next = input.stage === 100 ? 100 : nextStageOf(input.stage);
  const action: CanaryAction = input.stage === 100 ? "complete" : "advance";
  return {
    schema: 1,
    action,
    rollback: false,
    currentStage: input.stage,
    nextStage: next,
    breachedSlos: [],
    summary:
      action === "complete"
        ? `Canary rollout complete at 100% traffic (error=${input.errorRatePct}%, p99=${input.p99LatencyMs}ms).`
        : `Canary healthy at ${input.stage}% (error=${input.errorRatePct}%, p99=${input.p99LatencyMs}ms) — advancing to ${next}%.`,
  };
}
