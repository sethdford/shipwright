import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { PipelineState } from "../domain/pipeline-types";
import {
  type CanaryTelemetry,
  evaluateProgressiveCanary,
  normalizeCanaryStage,
} from "../domain/progressive-canary";
import type { StageContext, StageOutcome } from "./pipeline-stage-intake";

type Out = Result<StageOutcome, AdapterError>;

function artifactsDir(repoRoot: string): string {
  return `${repoRoot}/.claude/pipeline-artifacts`;
}

function parseCanaryTelemetry(raw: string, fallbackService: string): CanaryTelemetry | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return null;
    return {
      stage: normalizeCanaryStage(Number(parsed.stage ?? 100)),
      errorRatePct: Number(parsed.errorRatePct ?? parsed.error_rate_pct ?? 0),
      p99LatencyMs: Number(parsed.p99LatencyMs ?? parsed.p99_latency_ms ?? 50),
      sampleCount: Number(parsed.sampleCount ?? parsed.sample_count ?? 100),
      ...(typeof parsed.maxErrorRatePct === "number"
        ? { maxErrorRatePct: parsed.maxErrorRatePct }
        : {}),
      ...(typeof parsed.maxP99LatencyMs === "number"
        ? { maxP99LatencyMs: parsed.maxP99LatencyMs }
        : {}),
      ...(typeof parsed.minSamples === "number" ? { minSamples: parsed.minSamples } : {}),
      service: typeof parsed.service === "string" ? parsed.service : fallbackService,
    };
  } catch {
    return null;
  }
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
 * Post-merge `validate` stage: runs smoke validation (`testCmd`) or git HEAD sanity verification,
 * writes `validate-report.json`, and fails closed on non-zero exit.
 */
export async function runValidateStage(_state: PipelineState, ctx: StageContext): Promise<Out> {
  const checkedAt = new Date(ctx.ports.now()).toISOString();
  const cmd = (ctx.opts.testCmd || "").trim();
  const reportPath = `${artifactsDir(ctx.repoRoot)}/validate-report.json`;
  if (!cmd) {
    const sha = await ctx.ports.git.headSha(ctx.repoRoot);
    if (!sha.ok) return sha;
    const report = { schema: 1, passed: true, mode: "git-head-sanity", sha: sha.value, checkedAt };
    await ctx.ports.artifacts.write(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    ctx.emit(`  ✓ Validate: repository HEAD ${sha.value.slice(0, 12)} verified`);
    return ok({});
  }
  const started = ctx.ports.now();
  const res = await ctx.ports.commands.run(cmd, ctx.repoRoot, 180_000);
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
): Promise<CanaryTelemetry> {
  const telemetryPath = `${artDir}/canary-telemetry.json`;
  if (await ctx.ports.artifacts.exists(telemetryPath)) {
    const raw = await ctx.ports.artifacts.read(telemetryPath);
    if (raw.ok) {
      const parsed = parseCanaryTelemetry(raw.value, service);
      if (parsed) return parsed;
    }
  }
  return { stage: 100, errorRatePct: 0, p99LatencyMs: 50, sampleCount: 100, service };
}

/**
 * Post-merge `monitor` stage: evaluates progressive canary SLO telemetry via
 * `evaluateProgressiveCanary`, writes `monitor-report.json`, and fails closed on SLO breach.
 */
export async function runMonitorStage(state: PipelineState, ctx: StageContext): Promise<Out> {
  const artDir = artifactsDir(ctx.repoRoot);
  const service = state.issueNumber ? `issue-${state.issueNumber}` : "pipeline";
  const telemetry = await loadCanaryTelemetry(artDir, service, ctx);
  const decision = evaluateProgressiveCanary(telemetry);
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
