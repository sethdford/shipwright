import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { PipelineState } from "../domain/pipeline-types";
import {
  type CanaryTelemetry,
  evaluateProgressiveCanary,
  normalizeCanaryStage,
} from "../domain/progressive-canary";
import { rollBack, rolledBackEarlier } from "./pipeline-rollback";
import type { StageContext, StageOutcome } from "./pipeline-stage-intake";
import { watchDeploy, watchPlan } from "./pipeline-stage-monitor";

type Out = Result<StageOutcome, AdapterError>;

const ARTIFACTS = ".claude/pipeline-artifacts";

const finite = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

/** Reads telemetry; null unless every measured value is there. A missing number is not a healthy one. */
function parseCanaryTelemetry(raw: string, fallbackService: string): CanaryTelemetry | null {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const stage = finite(parsed.stage);
  const errorRatePct = finite(parsed.errorRatePct ?? parsed.error_rate_pct);
  const p99LatencyMs = finite(parsed.p99LatencyMs ?? parsed.p99_latency_ms);
  const sampleCount = finite(parsed.sampleCount ?? parsed.sample_count);
  if (stage === null || errorRatePct === null || p99LatencyMs === null || sampleCount === null) {
    return null;
  }
  const maxErrorRatePct = finite(parsed.maxErrorRatePct);
  const maxP99LatencyMs = finite(parsed.maxP99LatencyMs);
  const minSamples = finite(parsed.minSamples);
  return {
    stage: normalizeCanaryStage(stage),
    errorRatePct,
    p99LatencyMs,
    sampleCount,
    ...(maxErrorRatePct !== null ? { maxErrorRatePct } : {}),
    ...(maxP99LatencyMs !== null ? { maxP99LatencyMs } : {}),
    ...(minSamples !== null ? { minSamples } : {}),
    service: typeof parsed.service === "string" ? parsed.service : fallbackService,
  };
}

async function loadCanaryTelemetry(
  artDir: string,
  service: string,
  ctx: StageContext,
): Promise<{ readonly telemetry: CanaryTelemetry } | { readonly missing: string }> {
  const path = `${artDir}/canary-telemetry.json`;
  if (!(await ctx.ports.artifacts.exists(path))) return { missing: "no canary-telemetry.json" };
  const raw = await ctx.ports.artifacts.read(path);
  const telemetry = raw.ok ? parseCanaryTelemetry(raw.value, service) : null;
  return telemetry
    ? { telemetry }
    : { missing: "canary-telemetry.json is not valid telemetry (stage, error rate, p99, samples)" };
}

const deploys = (state: PipelineState): boolean =>
  state.stages.some((s) => s.id === "deploy" && s.enabled && s.gate !== "skip");

/** No verdict is possible: that fails a run that deployed, and is only a note in one that did not. */
async function reportNotMeasured(
  why: string,
  state: PipelineState,
  ctx: StageContext,
): Promise<Out> {
  const recordedAt = new Date(ctx.ports.now()).toISOString();
  const report = { schema: 1, action: "not_measured", rollback: false, reason: why, recordedAt };
  await ctx.ports.artifacts.write(
    `${ctx.repoRoot}/${ARTIFACTS}/monitor-report.json`,
    `${JSON.stringify(report, null, 2)}\n`,
  );
  await ctx.ports.durability.journal.append(ctx.fence, {
    type: "pipeline.monitor",
    at: recordedAt,
    data: { action: "not_measured", rollback: false, reason: why },
  });
  if (deploys(state)) {
    return err({ kind: "failed", message: `monitor: the deploy was not measured (${why})` });
  }
  ctx.emit(`  ○ Monitor: not measured (${why}; this pipeline does not deploy)`);
  return ok({});
}

/**
 * Post-merge `monitor` stage: watches the template's `health_url` and `log_cmd`, and evaluates canary
 * telemetry when there is any. Writes `monitor-report.json`. Fails closed: on too many errors, on an
 * SLO breach, and when a deploy was not measured at all.
 */
export async function runMonitorStage(state: PipelineState, ctx: StageContext): Promise<Out> {
  const undone = await rolledBackEarlier(ctx);
  if (undone) return err({ kind: "failed", message: `monitor: ${undone}` });
  const watch = watchPlan(state);
  if (watch) {
    const watched = await watchDeploy(watch, state, ctx);
    if (!watched.ok) return watched;
  }
  const artDir = `${ctx.repoRoot}/${ARTIFACTS}`;
  const service = state.issueNumber ? `issue-${state.issueNumber}` : "pipeline";
  const loaded = await loadCanaryTelemetry(artDir, service, ctx);
  const noVerdict = async (why: string) => (watch ? ok({}) : reportNotMeasured(why, state, ctx));
  if ("missing" in loaded) return noVerdict(loaded.missing);
  const decision = evaluateProgressiveCanary(loaded.telemetry);
  if (decision.action === "hold") return noVerdict(decision.summary);
  const recordedAt = new Date(ctx.ports.now()).toISOString();
  await ctx.ports.artifacts.write(
    `${artDir}/monitor-report.json`,
    `${JSON.stringify({ ...decision, recordedAt }, null, 2)}\n`,
  );
  await ctx.ports.durability.journal.append(ctx.fence, {
    type: "pipeline.monitor",
    at: recordedAt,
    data: {
      action: decision.action,
      rollback: decision.rollback,
      currentStage: decision.currentStage,
      nextStage: decision.nextStage,
      breachedSlos: decision.breachedSlos,
    },
  });
  if (decision.rollback) {
    const rollback = await rollBack(decision.summary, state, ctx);
    return err({ kind: "failed", message: `monitor SLO breach: ${decision.summary}${rollback}` });
  }
  ctx.emit(`  ✓ Monitor: ${decision.summary}`);
  return ok({});
}
