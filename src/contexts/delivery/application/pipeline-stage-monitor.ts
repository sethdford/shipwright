/** Watches a deploy: asks its health URL and reads its logs for the time that the template sets. */
import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import {
  addCheck,
  type Broken,
  brokenDeploy,
  errorsIn,
  NO_ERRORS,
  POLL_S,
  pollsFor,
  type WatchPlan,
  type WatchTally,
} from "../domain/deploy-watch";
import type { PipelineState } from "../domain/pipeline-types";
import { stageCount, stageText } from "../domain/stage-settings";
import { rollBack } from "./pipeline-rollback";
import type { StageContext, StageOutcome } from "./pipeline-stage-intake";

type Out = Result<StageOutcome, AdapterError>;

const LOG_TIMEOUT_MS = 60_000;
const START_WAITS_S = [5, 10, 20, 40];

const failed = (message: string): Out => err({ kind: "failed", message });

const pause = async (ctx: StageContext, seconds: number): Promise<void> => {
  await ctx.ports.sleep?.(seconds * 1000);
};

/** A health URL is healthy when it answers with a 2xx after redirects. */
async function isHealthy(url: string, ctx: StageContext): Promise<boolean> {
  const status = await ctx.ports.httpStatus?.(url);
  return typeof status === "number" && status >= 200 && status < 300;
}

function urlProblem(url: string, ctx: StageContext): string | null {
  if (!/^https?:\/\/\S+$/.test(url)) return `health_url is not an http(s) address: ${url}`;
  return ctx.ports.httpStatus ? null : "this build cannot ask a health_url";
}

/** Waits for a service that is still starting: five tries, 75 s in all. */
export async function healthAfterDeploy(url: string, ctx: StageContext): Promise<Out> {
  if (!url) return ok({});
  const problem = urlProblem(url, ctx);
  if (problem) return failed(`validate: ${problem}`);
  for (const wait of [...START_WAITS_S, null]) {
    if (await isHealthy(url, ctx)) {
      ctx.emit(`  ✓ Validate: ${url} is healthy`);
      return ok({});
    }
    if (wait !== null) await pause(ctx, wait);
  }
  return failed(`validate: ${url} is not healthy after ${START_WAITS_S.length + 1} tries`);
}

/** What the template asks to watch, or null when it names neither a URL nor a log command. */
export function watchPlan(state: PipelineState): WatchPlan | null {
  const healthUrl = stageText(state, "monitor", "health_url");
  const logCmd = stageText(state, "monitor", "log_cmd");
  if (!healthUrl && !logCmd) return null;
  return {
    healthUrl,
    logCmd,
    logPattern: stageText(state, "monitor", "log_pattern") || "ERROR|FATAL|PANIC",
    minutes: stageCount(state, "monitor", "duration_minutes", 5),
    maxErrors: stageCount(state, "monitor", "error_threshold", 5),
  };
}

function patternOf(text: string): RegExp | null {
  try {
    return new RegExp(text);
  } catch {
    return null;
  }
}

async function checkOnce(
  plan: WatchPlan,
  pattern: RegExp,
  tally: WatchTally,
  ctx: StageContext,
): Promise<WatchTally> {
  const healthy = plan.healthUrl ? await isHealthy(plan.healthUrl, ctx) : null;
  if (!plan.logCmd) return addCheck(tally, healthy, "", pattern);
  const res = await ctx.ports.commands.run(plan.logCmd, ctx.repoRoot, LOG_TIMEOUT_MS);
  const log = res.ok && res.value.passed ? (res.value.output ?? res.value.tail) : null;
  return addCheck(tally, healthy, log, pattern);
}

async function record(plan: WatchPlan, t: WatchTally, broken: Broken | null, ctx: StageContext) {
  const at = new Date(ctx.ports.now()).toISOString();
  const data = {
    ...{ action: broken ? "broken" : "healthy", minutes: plan.minutes, checks: t.checks },
    ...{
      healthFailures: t.healthFailures,
      logErrors: t.logErrors,
      maxErrors: plan.maxErrors,
      unread: t.unread,
    },
    ...(broken ? { reason: broken.why } : {}),
  };
  const report = `${ctx.repoRoot}/.claude/pipeline-artifacts/monitor-report.json`;
  const text = JSON.stringify({ schema: 1, ...data, recordedAt: at }, null, 2);
  await ctx.ports.artifacts.write(report, `${text}\n`);
  await ctx.ports.durability.journal.append(ctx.fence, { type: "pipeline.monitor", at, data });
}

export async function watchDeploy(
  plan: WatchPlan,
  state: PipelineState,
  ctx: StageContext,
): Promise<Out> {
  const problem = plan.healthUrl ? urlProblem(plan.healthUrl, ctx) : null;
  if (problem) return failed(`monitor: ${problem}`);
  const pattern = patternOf(plan.logPattern);
  if (!pattern) return failed(`monitor: log_pattern is not a valid pattern: ${plan.logPattern}`);
  const polls = pollsFor(plan.minutes);
  ctx.emit(`  Watching the deploy for ${plan.minutes} min (${polls} checks)`);
  let tally = NO_ERRORS;
  let broken: Broken | null = null;
  while (tally.checks < polls && !broken) {
    if (tally.checks > 0) await pause(ctx, POLL_S);
    tally = await checkOnce(plan, pattern, tally, ctx);
    broken = brokenDeploy(tally, plan, tally.checks === polls);
  }
  await record(plan, tally, broken, ctx);
  if (broken) {
    const rollback = broken.proven ? await rollBack(broken.why, state, ctx) : "";
    return failed(`monitor: the deploy looks broken: ${broken.why}${rollback}`);
  }
  ctx.emit(
    `  ✓ Monitor: ${tally.checks} checks in ${plan.minutes} min, ${errorsIn(tally)} error(s)`,
  );
  return ok({});
}
