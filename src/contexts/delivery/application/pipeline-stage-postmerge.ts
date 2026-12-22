import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { PipelineState } from "../domain/pipeline-types";
import {
  type CanaryTelemetry,
  evaluateProgressiveCanary,
  normalizeCanaryStage,
} from "../domain/progressive-canary";
import type { StageContext, StageOutcome } from "./pipeline-stage-intake";
import { resolvePipelineTestCmd } from "./pipeline-test-cmd";

type Out = Result<StageOutcome, AdapterError>;

// The same 30 min as the `test` stage: it may run the same suite.
const VALIDATE_TIMEOUT_MS = 1_800_000;

function artifactsDir(repoRoot: string): string {
  return `${repoRoot}/.claude/pipeline-artifacts`;
}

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

/**
 * Post-merge `deploy` stage: invokes configured `PipelinePorts.deploy` adapter and writes a
 * durable receipt + journal record. Always fails closed when no deploy target is configured.
 */
export async function runDeployStage(state: PipelineState, ctx: StageContext): Promise<Out> {
  if (!ctx.ports.deploy) {
    return err({
      kind: "failed",
      message:
        "deploy stage requires a configured deploy target (set SHIPWRIGHT_DEPLOY_CMD or configure PipelinePorts.deploy)",
    });
  }
  const res = await ctx.ports.deploy.deploy({
    repoRoot: ctx.repoRoot,
    branch: state.branch,
    baseBranch: ctx.opts.baseBranch,
    prUrl: state.prUrl,
    issueNumber: state.issueNumber,
    environment: "production",
  });
  if (!res.ok) return res;
  if (!res.value.deployed) {
    return err({ kind: "failed", message: `deploy did not complete: ${res.value.summary}` });
  }
  const receipt = {
    schema: 1,
    deployed: true,
    environment: res.value.environment,
    deploymentUrl: res.value.deploymentUrl,
    summary: res.value.summary,
    recordedAt: new Date(ctx.ports.now()).toISOString(),
  };
  await ctx.ports.artifacts.write(
    `${artifactsDir(ctx.repoRoot)}/deploy-receipt.json`,
    `${JSON.stringify(receipt, null, 2)}\n`,
  );
  await ctx.ports.durability.journal.append(ctx.fence, {
    type: "pipeline.deploy",
    at: receipt.recordedAt,
    data: receipt,
  });
  ctx.emit(`  ✓ Deploy (${res.value.environment}): ${res.value.summary}`);
  return ok({});
}

/**
 * Post-merge `validate` stage: runs the test command (`--test-cmd`, else the one the `test` stage used
 * or detects), writes `validate-report.json`, and fails closed on non-zero exit or with no command.
 */
export async function runValidateStage(state: PipelineState, ctx: StageContext): Promise<Out> {
  const checkedAt = new Date(ctx.ports.now()).toISOString();
  const cmd = (state.lastTestCommand || (await resolvePipelineTestCmd(state, ctx))).trim();
  const reportPath = `${artifactsDir(ctx.repoRoot)}/validate-report.json`;
  if (!cmd) {
    const report = { schema: 1, passed: false, mode: "not-measured", checkedAt };
    await ctx.ports.artifacts.write(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    return err({
      kind: "failed",
      message: "validate: nothing was checked, no test command is set or detected (use --test-cmd)",
    });
  }
  const started = ctx.ports.now();
  const res = await ctx.ports.commands.run(cmd, ctx.repoRoot, VALIDATE_TIMEOUT_MS);
  if (!res.ok) return res;
  const report = {
    schema: 1,
    passed: res.value.passed,
    mode: "command",
    command: cmd,
    durationMs: Math.max(0, ctx.ports.now() - started),
    checkedAt,
  };
  await ctx.ports.artifacts.write(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  if (!res.value.passed) {
    return err({
      kind: "failed",
      message: `validate stage failed (${cmd}): ${res.value.tail.trim() || "non-zero exit"}`,
    });
  }
  ctx.emit(`  ✓ Validate: smoke check passed (${cmd})`);
  return ok({});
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
    `${artifactsDir(ctx.repoRoot)}/monitor-report.json`,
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
 * Post-merge `monitor` stage: evaluates progressive canary SLO telemetry via
 * `evaluateProgressiveCanary`, writes `monitor-report.json`, and fails closed on SLO breach.
 */
export async function runMonitorStage(state: PipelineState, ctx: StageContext): Promise<Out> {
  const artDir = artifactsDir(ctx.repoRoot);
  const service = state.issueNumber ? `issue-${state.issueNumber}` : "pipeline";
  const loaded = await loadCanaryTelemetry(artDir, service, ctx);
  if ("missing" in loaded) return reportNotMeasured(loaded.missing, state, ctx);
  const decision = evaluateProgressiveCanary(loaded.telemetry);
  if (decision.action === "hold") return reportNotMeasured(decision.summary, state, ctx);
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
    return err({ kind: "failed", message: `monitor SLO breach: ${decision.summary}` });
  }
  ctx.emit(`  ✓ Monitor: ${decision.summary}`);
  return ok({});
}

/** Persists run cost to `PipelinePorts.costs` and appends durable `pipeline.cost` + `cost.recorded` events. */
export async function recordRunCostEvents(
  final: PipelineState,
  model: string,
  fence: StageContext["fence"],
  ports: StageContext["ports"],
): Promise<void> {
  await ports.costs.record({
    inputTokens: final.inputTokens,
    outputTokens: final.outputTokens,
    model,
    issueNumber: final.issueNumber,
    costUsd: final.costUsd,
  });
  const at = new Date(ports.now()).toISOString();
  const data = {
    inputTokens: final.inputTokens,
    outputTokens: final.outputTokens,
    costUsd: final.costUsd,
    model,
    issueNumber: final.issueNumber,
  };
  await ports.durability.journal.append(fence, { type: "pipeline.cost", at, data });
  await ports.durability.journal.append(fence, { type: "cost.recorded", at, data });
}
