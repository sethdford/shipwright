/** Takes a broken deploy back, when the template's `monitor.auto_rollback` is on (ADR-0051). */
import type { PipelineState } from "../domain/pipeline-types";
import { stageFlag } from "../domain/stage-settings";
import type { StageContext } from "./pipeline-stage-intake";

const file = (ctx: StageContext, name: string) =>
  `${ctx.repoRoot}/.claude/pipeline-artifacts/${name}`;

async function readJson(path: string, ctx: StageContext): Promise<Record<string, unknown>> {
  const raw = await ctx.ports.artifacts.read(path);
  if (!raw.ok) return {};
  try {
    const parsed: unknown = JSON.parse(raw.value);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Names the deploy that is live now by the time in its receipt. */
async function currentDeploy(ctx: StageContext): Promise<string> {
  const { recordedAt } = await readJson(file(ctx, "deploy-receipt.json"), ctx);
  return typeof recordedAt === "string" ? recordedAt : "";
}

/**
 * Why a resumed `monitor` must not pass: after a rollback the old version answers, and it is healthy.
 * A new deploy writes a new receipt, and then the watch counts again.
 */
export async function rolledBackEarlier(ctx: StageContext): Promise<string | null> {
  const { deploy, status } = await readJson(file(ctx, "rollback-report.json"), ctx);
  if (!deploy || deploy !== (await currentDeploy(ctx))) return null;
  return `a rollback of this deploy was started (${String(status)}), so there is nothing to measure. Deploy again to go on.`;
}

async function record(deploy: string, status: string, reason: string, ctx: StageContext) {
  const at = new Date(ctx.ports.now()).toISOString();
  const data = { deploy, status, reason };
  await ctx.ports.artifacts.write(
    file(ctx, "rollback-report.json"),
    `${JSON.stringify({ schema: 1, ...data, recordedAt: at }, null, 2)}\n`,
  );
  await ctx.ports.durability.journal.append(ctx.fence, { type: "pipeline.rollback", at, data });
}

/** Rolls the run's own deploy back, once. Returns what to add to the failure message. */
export async function rollBack(
  reason: string,
  state: PipelineState,
  ctx: StageContext,
): Promise<string> {
  if (!stageFlag(state, "monitor", "auto_rollback")) return "";
  if (state.stageStatuses.deploy !== "complete") return "";
  if (!ctx.ports.rollback) {
    return ". The broken version is still live: auto_rollback is on, but SHIPWRIGHT_ROLLBACK_CMD is not set";
  }
  const deploy = await currentDeploy(ctx);
  // Written first: a run that dies during the rollback must not measure the old version later.
  await record(deploy, "started", reason, ctx);
  ctx.emit("  Rolling the deploy back");
  const res = await ctx.ports.rollback(ctx.repoRoot);
  await record(deploy, res.ok ? "done" : "failed", reason, ctx);
  if (!res.ok) {
    return `. The rollback failed, so the broken version may still be live: ${res.error.message}`;
  }
  ctx.emit("  ✓ Rolled back");
  return ". The deploy was rolled back";
}
