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
import {
  addUsage,
  alsoSpent,
  type Learned,
  type StageFailure,
  type StageUsage,
} from "../domain/stage-usage";
import { DEFAULT_LIMITS, EMPTY_HISTORY, type StewardHistory } from "../domain/steward-policy";
import { DEFAULT_REVIEW_BOTS } from "../domain/steward-reviews";
import type { StewardPorts } from "../ports";
import type { StageContext, StageResult } from "./pipeline-stage-intake";
import { mergeBaseRound, runFixRound } from "./pipeline-steward-rounds";
import { inspectPull, rerunJobs, type StewardReport } from "./steward";

/** Outside CI a PR with no checks after this long has no CI (with --ci it is never done). */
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
  /** Polls in a row that waited for the log of a failed check. */
  logWaits: number;
  /** Checks that are run again because an agent found nothing to change. */
  chance: readonly string[];
  /** People whose review comments a fix round answered. */
  askedBy: readonly string[];
  /** Comments that were part of a round which changed the code. */
  answered: readonly number[];
  /** Who wrote a comment for which an agent found nothing to change. */
  unmoved: readonly string[];
}

/** GitHub serves a job's log some time after the job ended (#357): polls to wait before going on without it. */
const MAX_LOG_WAITS = 5;

/** True while a fix would start without knowing what failed, and waiting can still help. */
function waitForLogs(ctx: StageContext, report: StewardReport, loop: Loop): boolean {
  const unread = report.decision.fixFailures.filter((f) => f.unread);
  if (unread.length === 0) {
    loop.logWaits = 0;
    return false;
  }
  const what = unread.map((f) => `${f.name}: ${f.unread}`).join("; ");
  ctx.emit(`  ⚠ Steward PR #${report.pr}: cannot read the log of a failed check (${what})`);
  loop.logWaits += 1;
  return loop.logWaits <= MAX_LOG_WAITS;
}

async function rerun(
  ctx: StageContext,
  ports: StewardPorts,
  pr: number,
  jobs: { readonly ids: readonly number[]; readonly names: readonly string[] },
  loop: Loop,
): Promise<Result<unknown, AdapterError>> {
  const r = await rerunJobs(ports, pr, jobs.ids, ctx.fence);
  if (r.ok) {
    loop.history = { ...loop.history, rerunChecks: [...loop.history.rerunChecks, ...jobs.names] };
    loop.restartedAt = ctx.ports.now();
  }
  return r;
}

/**
 * The agent found nothing to change. A check can fail by chance, so each failed one runs once more on
 * the same code (#357). Null when that is not possible: a review comment is open, or it had its turn.
 */
async function rerunUnchanged(
  ctx: StageContext,
  ports: StewardPorts,
  report: StewardReport,
  loop: Loop,
): Promise<Result<unknown, AdapterError> | null> {
  const { fixFailures, fixComments } = report.decision;
  const ids = fixFailures.flatMap((f) => (f.jobId === null ? [] : [f.jobId]));
  const names = fixFailures.map((f) => f.name);
  const again = names.some((n) => loop.history.rerunChecks.includes(n));
  if (ids.length === 0 || ids.length < names.length || fixComments.length > 0 || again) return null;
  ctx.emit(`  Steward PR #${report.pr}: nothing to change, running again: ${names.join(", ")}`);
  loop.chance = [...loop.chance, ...names];
  return rerun(ctx, ports, report.pr, { ids, names }, loop);
}

/**
 * The agent found nothing to change for the review comments alone. Failing the run would leave a green PR
 * without its merge stage (#9456), so the comments are settled here, and a person looks at them unless an
 * earlier round already changed the code for them. False when a check failed too.
 */
function settleComments(ctx: StageContext, report: StewardReport, loop: Loop): boolean {
  const { fixFailures, fixComments } = report.decision;
  if (fixFailures.length > 0 || fixComments.length === 0) return false;
  ctx.emit(`  Steward PR #${report.pr}: nothing to change for ${fixComments.length} comment(s)`);
  const settled = fixComments.map((c) => [String(c.id), DEFAULT_LIMITS.maxCommentAttempts]);
  const commentAttempts = { ...loop.history.commentAttempts, ...Object.fromEntries(settled) };
  loop.history = { ...loop.history, commentAttempts };
  const open = fixComments.filter((c) => !loop.answered.includes(c.id));
  loop.unmoved = [...loop.unmoved, ...open.map((c) => c.author)];
  loop.askedBy = loop.askedBy.filter((a) => !loop.unmoved.includes(a));
  return true;
}

/** A person who asked for a change looks at the answer; a review bot does not have to. */
const peopleWhoAsked = (report: StewardReport): string[] =>
  report.decision.fixComments
    .map((c) => c.author)
    .filter((a) => !DEFAULT_REVIEW_BOTS.includes(a.toLowerCase()));

/** One round that may change the PR; a finished Result ends the stage, null means poll again. */
async function changeRound(
  state: PipelineState,
  ctx: StageContext,
  ports: StewardPorts,
  report: StewardReport,
  loop: Loop,
): Promise<Out | null> {
  loop.askedBy = [...loop.askedBy, ...peopleWhoAsked(report)];
  const runRound = report.decision.action === "fix" ? runFixRound : mergeBaseRound;
  const fixed = await runRound(state, ctx, report, loop.history.rounds + 1);
  if (!fixed.ok && fixed.error.nothingToRepair && settleComments(ctx, report, loop)) {
    loop.spent = addUsage(loop.spent, fixed.error.usage ?? {});
  } else if (!fixed.ok) {
    const again = fixed.error.nothingToRepair
      ? await rerunUnchanged(ctx, ports, report, loop)
      : null;
    if (!again) return fixed;
    loop.spent = addUsage(loop.spent, fixed.error.usage ?? {});
    if (!again.ok) return again;
  } else {
    loop.spent = addUsage(loop.spent, fixed.value);
    loop.chance = [];
    loop.answered = [...loop.answered, ...report.decision.fixComments.map((c) => c.id)];
  }
  loop.history = afterFix(loop.history, report);
  loop.restartedAt = ctx.ports.now();
  return null;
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
  if (d.action === "done") return ok({ updates: { ...learnedSoFar(loop), stewardDone: true } });
  if (d.action === "stop") return fail(`steward stopped: ${d.reason}; PR left open`);
  if (d.action === "rerun") {
    const jobs = { ids: d.rerunJobs, names: d.rerunChecks };
    const r = await rerun(ctx, ports, report.pr, jobs, loop);
    return r.ok ? null : r;
  }
  if (d.action === "wait" || waitForLogs(ctx, report, loop)) return null;
  return changeRound(state, ctx, ports, report, loop);
}

/**
 * What the merge stage must know about this pass: a green check that was red on the same code is no full
 * proof, and a person looks at the answer to their comment.
 */
function learnedSoFar(loop: Loop): Learned {
  const names = (who: readonly string[]) => [...new Set(who)].join(", ");
  const why = [
    loop.unmoved.length > 0
      ? `an agent found nothing to change for a review comment of ${names(loop.unmoved)}`
      : "",
    loop.askedBy.length > 0 ? `it answers a review comment of ${names(loop.askedBy)}` : "",
  ].filter(Boolean);
  const notRechecked = why.join("; ");
  return { passedOnRerun: loop.chance.join(", "), ...(notRechecked ? { notRechecked } : {}) };
}

const FEW_CHECKS = 3;
const SOON_S = 10;

/** With few checks left it looks more often: only then can a look end the wait, and each one costs API requests. */
const pauseS = (everyS: number, pending: number): number =>
  pending > 0 && pending <= FEW_CHECKS ? Math.min(SOON_S, everyS) : everyS;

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
    let pending = 0;
    const report = await inspect(ports, pr, loop.history, noChecksOk, maxRounds, canMerge);
    if (!report.ok) {
      loop.errors += 1;
      if (loop.errors >= 3) return fail(`steward: cannot read PR #${pr}: ${report.error.message}`);
    } else {
      loop.errors = 0;
      pending = report.value.checks.pending;
      const done = await act(state, ctx, ports, report.value, loop);
      if (done) return done;
    }
    await sleep(ctx, pauseS(setting("poll_interval_s", 30), pending) * 1000);
  }
  return fail(`steward: PR #${pr} not green after ${Math.round(waitMs / 60_000)} min; left open`);
}

/** A run that goes on after this failure can then check the changes of this pass again (ADR-0089). */
async function leaveWord(error: StageFailure, loop: Loop, ctx: StageContext): Promise<Out> {
  const head = await ctx.ports.git.headSha(ctx.repoRoot);
  const at = head.ok ? { stewardStoppedAt: head.value } : {};
  return err({ ...error, learned: { ...learnedSoFar(loop), ...at } });
}

/** `steward`: drives the PR to green and reports what its fix rounds cost, whatever the result. */
export async function runStewardStage(state: PipelineState, ctx: StageContext): Promise<Out> {
  if (ctx.opts.noGithub) return ok({});
  const ports = stewardPorts(ctx);
  if (!ports) return fail("steward: GitHub steward ports unavailable; not merging unchecked");
  const pr = prNumberFromUrl(state.prUrl);
  if (pr === null) return fail(`steward: no PR number in "${state.prUrl}"`);
  const loop: Loop = {
    ...{ history: EMPTY_HISTORY, spent: {}, errors: 0 },
    ...{ logWaits: 0, chance: state.passedOnRerun?.split(", ").filter(Boolean) ?? [] },
    ...{ askedBy: [], answered: [], unmoved: [] },
  };
  const done = await watchPr(state, ctx, ports, pr, loop);
  return alsoSpent(done.ok ? done : await leaveWord(done.error, loop, ctx), loop.spent);
}
