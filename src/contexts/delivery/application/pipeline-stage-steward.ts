/**
 * The TypeScript pipeline's `steward` stage (ADR-0017); `merge` is in pipeline-stage-merge.ts. Until these existed the stages
 * printed "completed" and did nothing, so a CI pipeline run ended "complete" with its PR still open
 * and unchecked. `steward` watches the PR until its checks are green: it re-runs an infra failure
 * once and runs a fix round (build loop in a disposable clone, judged patch, push) for code failures
 * and review comments, or merges the base in when the PR conflicts with it. It fails closed.
 */
import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { PipelineState } from "../domain/pipeline-types";
import { stageCount } from "../domain/stage-settings";
import { addUsage, alsoSpent, type StageUsage } from "../domain/stage-usage";
import { DEFAULT_LIMITS, EMPTY_HISTORY, type StewardHistory } from "../domain/steward-policy";
import { DEFAULT_REVIEW_BOTS } from "../domain/steward-reviews";
import type { StewardPorts } from "../ports";
import type { StageContext, StageResult } from "./pipeline-stage-intake";
import { mergeBaseRound, runFixRound } from "./pipeline-steward-rounds";
import { inspectPull, rerunJobs, type StewardReport } from "./steward";

/** Outside CI a PR with no checks after this long has no CI (SW_REQUIRE_CI semantics in CI). */
const NO_CHECKS_GRACE_MS = 600_000;

type Out = StageResult;

const fail = (message: string): Out => err({ kind: "failed", message });

/** The PR number at the end of a GitHub pull URL, or null. */
export function prNumberFromUrl(url: string): number | null {
  const m = /\/pull\/(\d+)\/?\s*$/.exec(url.trim());
  return m?.[1] ? Number(m[1]) : null;
}

export function stewardPorts(ctx: StageContext): StewardPorts | null {
  return ctx.ports.steward ?? null;
}

function sleep(ctx: StageContext, ms: number): Promise<void> {
  return ctx.ports.sleep ? ctx.ports.sleep(ms) : Promise.resolve();
}

export async function inspect(
  ports: StewardPorts,
  pr: number,
  history: StewardHistory,
  noChecksOk: boolean,
  maxRounds = DEFAULT_LIMITS.maxRounds,
  canMergeBase = false,
): Promise<Result<StewardReport, AdapterError>> {
  return inspectPull(ports, {
    pr,
    history,
    limits: { ...DEFAULT_LIMITS, maxRounds },
    bots: new Set(DEFAULT_REVIEW_BOTS),
    noChecksOk,
    canMergeBase,
  });
}

function afterFix(h: StewardHistory, report: StewardReport): StewardHistory {
  return {
    ...h,
    rounds: h.rounds + 1,
    fixedSignatures: [...h.fixedSignatures, report.decision.fixFailures.map((f) => f.signature)],
  };
}

interface Loop {
  history: StewardHistory;
  spent: StageUsage;
  errors: number;
  /** When the steward last pushed or re-ran a check: CI starts again then, so its wait does too. */
  restartedAt?: number;
}

/** Acts on one inspect report: a finished Result ends the stage, null means poll again. */
async function act(
  state: PipelineState,
  ctx: StageContext,
  ports: StewardPorts,
  report: StewardReport,
  loop: Loop,
): Promise<Out | null> {
  const d = report.decision;
  ctx.emit(`  Steward PR #${report.pr}: ${d.action} (${d.reason})`);
  if (d.action === "done") return ok({ updates: { stewardDone: true } });
  if (d.action === "stop") return fail(`steward stopped: ${d.reason}; PR left open`);
  if (d.action === "rerun") {
    const r = await rerunJobs(ports, report.pr, d.rerunJobs, ctx.fence);
    if (!r.ok) return r;
    loop.history = {
      ...loop.history,
      rerunChecks: [...loop.history.rerunChecks, ...d.rerunChecks],
    };
    loop.restartedAt = ctx.ports.now();
  } else if (d.action === "fix" || d.action === "merge-base") {
    const runRound = d.action === "fix" ? runFixRound : mergeBaseRound;
    const fixed = await runRound(state, ctx, report, loop.history.rounds + 1);
    if (!fixed.ok) return fixed;
    loop.spent = addUsage(loop.spent, fixed.value);
    loop.history = afterFix(loop.history, report);
    loop.restartedAt = ctx.ports.now();
  }
  return null;
}

/** Rounds of inspect -> act until the PR is green (done), stopped, or out of time. */
async function watchPr(
  state: PipelineState,
  ctx: StageContext,
  ports: StewardPorts,
  pr: number,
  loop: Loop,
): Promise<Out> {
  const start = ctx.ports.now();
  const setting = (key: string, fallback: number) => stageCount(state, "steward", key, fallback);
  const waitMs = setting("wait_timeout_s", 3600) * 1000;
  const maxRounds = setting("max_rounds", DEFAULT_LIMITS.maxRounds);
  const canMerge = ctx.ports.baseMerge !== undefined;
  // The wait counts from the last push or re-run, not from the start: a fix round and a fresh CI run took
  // most of the hour, and a PR that went green 6 minutes later was given up on (#9215). The
  // round limit still bounds the whole stage.
  while (ctx.ports.now() - (loop.restartedAt ?? start) < waitMs) {
    const noChecksOk = !ctx.opts.ciMode && ctx.ports.now() - start >= NO_CHECKS_GRACE_MS;
    const report = await inspect(ports, pr, loop.history, noChecksOk, maxRounds, canMerge);
    if (!report.ok) {
      loop.errors += 1;
      if (loop.errors >= 3) return fail(`steward: cannot read PR #${pr}: ${report.error.message}`);
    } else {
      loop.errors = 0;
      const done = await act(state, ctx, ports, report.value, loop);
      if (done) return done;
    }
    await sleep(ctx, setting("poll_interval_s", 60) * 1000);
  }
  return fail(`steward: PR #${pr} not green after ${Math.round(waitMs / 60_000)} min; left open`);
}

/** `steward`: drives the PR to green and reports what its fix rounds cost, whatever the result. */
export async function runStewardStage(state: PipelineState, ctx: StageContext): Promise<Out> {
  if (ctx.opts.noGithub) return ok({});
  const ports = stewardPorts(ctx);
  if (!ports) return fail("steward: GitHub steward ports unavailable; not merging unchecked");
  const pr = prNumberFromUrl(state.prUrl);
  if (pr === null) return fail(`steward: no PR number in "${state.prUrl}"`);
  const loop: Loop = { history: EMPTY_HISTORY, spent: {}, errors: 0 };
  return alsoSpent(await watchPr(state, ctx, ports, pr, loop), loop.spent);
}
