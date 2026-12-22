/**
 * The TypeScript pipeline's `steward` stage (ADR-0017); `merge` is in pipeline-stage-merge.ts. Until these existed the stages
 * printed "completed" and did nothing, so a CI pipeline run ended "complete" with its PR still open
 * and unchecked. `steward` watches the PR until its checks are green: it re-runs an infra failure
 * once and runs a fix round (build loop in a disposable clone, judged patch, push) for code failures
 * and review comments. It fails closed.
 */
import { idempotencyKey } from "../../../shared/kernel/durability";
import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { PipelineState } from "../domain/pipeline-types";
import { stageCount, stageModel } from "../domain/stage-settings";
import { addUsage, alsoSpent, type StageUsage } from "../domain/stage-usage";
import type { FixBrief } from "../domain/steward-brief";
import { DEFAULT_LIMITS, EMPTY_HISTORY, type StewardHistory } from "../domain/steward-policy";
import { DEFAULT_REVIEW_BOTS } from "../domain/steward-reviews";
import type { StewardPorts } from "../ports";
import type { StageContext, StageResult } from "./pipeline-stage-intake";
import { resolvePipelineTestCmd } from "./pipeline-stages";
import { inspectPull, rerunJobs, type StewardReport } from "./steward";

/** Outside CI a PR with no checks after this long has no CI (SW_REQUIRE_CI semantics in CI). */
const NO_CHECKS_GRACE_MS = 600_000;
const MAX_BRIEF_CHARS = 60_000;

type Out = StageResult;

const fail = (message: string): Out => err({ kind: "failed", message });

/** The PR number at the end of a GitHub pull URL, or null. */
export function prNumberFromUrl(url: string): number | null {
  const m = /\/pull\/(\d+)\/?\s*$/.exec(url.trim());
  return m?.[1] ? Number(m[1]) : null;
}

function untrustedItem(label: string, text: string): string {
  const safe = text.replace(/<\/?untrusted_input[^>]*>/gi, "[redacted-tag]");
  return `<untrusted_input source="${label.replace(/["<>]/g, "'")}">\n${safe}\n</untrusted_input>`;
}

/** The fixer's goal: trusted instructions, then each failure or comment as an untrusted block. */
export function stewardFixGoal(brief: FixBrief): string {
  const parts = [brief.instructions, ...brief.items.map((i) => untrustedItem(i.label, i.text))];
  return parts.join("\n\n").slice(0, MAX_BRIEF_CHARS);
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
): Promise<Result<StewardReport, AdapterError>> {
  return inspectPull(ports, {
    pr,
    history,
    limits: { ...DEFAULT_LIMITS, maxRounds },
    bots: new Set(DEFAULT_REVIEW_BOTS),
    noChecksOk,
  });
}

/** Applies the fixer's judged patch to the trusted checkout and pushes the PR branch. */
async function applyAndPush(
  state: PipelineState,
  ctx: StageContext,
  base: string,
  clone: string,
  round: number,
): Promise<Result<true, AdapterError>> {
  const msg = `fix: address CI and review feedback (steward round ${round})`;
  const applied = await ctx.ports.handoff.exportAndApply(ctx.repoRoot, base, clone, msg);
  if (!applied.ok) return applied;
  if (!applied.value.applied) return err({ kind: "failed", message: "steward: no change" });
  const cur = await ctx.ports.git.currentBranch(ctx.repoRoot);
  const branch = state.branch || (cur.ok ? cur.value : "");
  if (!branch) return err({ kind: "failed", message: "steward: no branch to push" });
  const key = idempotencyKey("pipeline", state.runId, "steward-push", String(round));
  const pushed = await ctx.ports.githubWriter.pushBranch(ctx.fence, key, ctx.repoRoot, branch);
  return pushed.ok ? ok(true) : pushed;
}

/** One fix round: build loop in a disposable clone of the PR head, judged patch, push. */
async function runFixRound(
  state: PipelineState,
  ctx: StageContext,
  report: StewardReport,
  round: number,
): Promise<Out> {
  if (!report.brief) return fail("steward: fix decision without a brief");
  const base = await ctx.ports.git.headSha(ctx.repoRoot);
  if (!base.ok) return base;
  if (base.value !== report.headSha) {
    return fail(`steward: local head ${base.value.slice(0, 12)} is not the PR head`);
  }
  const clone = await ctx.ports.handoff.prepare(ctx.repoRoot, base.value);
  if (!clone.ok) return clone;
  try {
    const built = await ctx.ports.loopRunner.runBuildLoop({
      repoDir: clone.value,
      goal: stewardFixGoal(report.brief),
      testCmd: await resolvePipelineTestCmd(state, ctx),
      maxIterations: stageCount(state, "steward", "max_iterations", 6),
      model: stageModel(state, "steward", ctx.opts.model, undefined),
      local: true,
      lessonRun: { repoRoot: ctx.repoRoot, runId: state.runId },
    });
    if (!built.ok) return built;
    const usage = addUsage(built.value, {});
    const pushed = await applyAndPush(state, ctx, base.value, clone.value, round);
    return pushed.ok ? ok(usage) : err({ ...pushed.error, usage });
  } finally {
    await ctx.ports.handoff.cleanup(clone.value);
  }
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
  } else if (d.action === "fix") {
    const fixed = await runFixRound(state, ctx, report, loop.history.rounds + 1);
    if (!fixed.ok) return fixed;
    loop.spent = addUsage(loop.spent, fixed.value);
    loop.history = afterFix(loop.history, report);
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
  while (ctx.ports.now() - start < waitMs) {
    const noChecksOk = !ctx.opts.ciMode && ctx.ports.now() - start >= NO_CHECKS_GRACE_MS;
    const report = await inspect(ports, pr, loop.history, noChecksOk, maxRounds);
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
