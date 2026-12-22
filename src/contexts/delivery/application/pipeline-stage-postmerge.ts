import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { PipelineState } from "../domain/pipeline-types";
import { stageText } from "../domain/stage-settings";
import type { StageContext, StageOutcome } from "./pipeline-stage-intake";
import { healthAfterDeploy } from "./pipeline-stage-monitor";
import { resolvePipelineTestCmd } from "./pipeline-test-cmd";

type Out = Result<StageOutcome, AdapterError>;

// The same 30 min as the `test` stage: it may run the same suite.
const VALIDATE_TIMEOUT_MS = 1_800_000;

function artifactsDir(repoRoot: string): string {
  return `${repoRoot}/.claude/pipeline-artifacts`;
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
 * Post-merge `validate` stage: runs the template's `smoke_cmd`, else the test command (`--test-cmd`, or
 * the one the `test` stage used or detects), then asks `health_url`. Fails closed when a check fails
 * and when there is nothing to check.
 */
export async function runValidateStage(state: PipelineState, ctx: StageContext): Promise<Out> {
  const checkedAt = new Date(ctx.ports.now()).toISOString();
  const smoke = stageText(state, "validate", "smoke_cmd");
  const tests = state.lastTestCommand || (await resolvePipelineTestCmd(state, ctx));
  const cmd = (smoke || tests).trim();
  const reportPath = `${artifactsDir(ctx.repoRoot)}/validate-report.json`;
  if (!cmd) {
    const report = { schema: 1, passed: false, mode: "not-measured", checkedAt };
    await ctx.ports.artifacts.write(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    return err({
      kind: "failed",
      message:
        "validate: nothing was checked, no smoke_cmd is in the template, and no test command is set or detected (use --test-cmd)",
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
  ctx.emit(`  ✓ Validate: ${smoke ? "smoke check" : "tests"} passed (${cmd})`);
  return healthAfterDeploy(stageText(state, "validate", "health_url"), ctx);
}

/** Appends what the run cost to its journal. The ledger already has every call (`meteredAgent`). */
export async function recordRunCostEvents(
  final: PipelineState,
  model: string,
  fence: StageContext["fence"],
  ports: StageContext["ports"],
): Promise<void> {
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
