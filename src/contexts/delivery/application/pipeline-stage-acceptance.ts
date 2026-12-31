import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { AcceptanceGateResult } from "../acceptance-ports";
import { notRedMessage } from "../domain/acceptance-not-red";
import { HIGH_RISK_NOTE } from "../domain/high-risk-paths";
import type { AcceptanceMode, PipelineState } from "../domain/pipeline-types";
import type { StageFailure, StageUsage } from "../domain/stage-usage";
import { decisionBrief } from "../domain/test-objection";
import { recordUsage } from "./metered-agent";
import type { StageContext } from "./pipeline-stage-intake";

/** What the build needs to know about the locked acceptance tests (ADR-0015). */
export interface PreparedAcceptance {
  readonly brief: string;
  readonly tests: readonly string[];
  /** The lock, when failing locked tests block the change (`enforce`). */
  readonly lockFile?: string;
  /** Why the first locked tests were replaced (ADR-0058); empty when they were not. */
  readonly replaced: string;
  readonly usage: StageUsage;
}

const NOTHING_LOCKED: PreparedAcceptance = { brief: "", tests: [], replaced: "", usage: {} };

const modeOf = (ctx: StageContext) => ctx.opts.acceptanceMode ?? "enforce";

function emitLog(ctx: StageContext, log: string): void {
  for (const line of log.split("\n")) if (line.trim()) ctx.emit(`  ${line}`);
}

/** Stops the run in `enforce`; in `warn` says so and goes on without locked tests. */
function notLocked(ctx: StageContext, why: string, usage: StageUsage) {
  if (modeOf(ctx) === "enforce") {
    return err<StageFailure>({ kind: "failed", message: why, usage });
  }
  const [first = "", ...rest] = why.split("\n");
  ctx.emit(`  ⚠ ${first} (warn mode: building without them)`);
  for (const line of rest) if (line.trim()) ctx.emit(`    ${line}`);
  return ok({ ...NOTHING_LOCKED, usage });
}

/** In `warn` mode failing locked tests block nothing, so the build loop does not get the lock. */
const blocking = (mode: AcceptanceMode, lockFile?: string) =>
  lockFile && mode === "enforce" ? { lockFile } : {};

/**
 * The trusted checkout's own commands for the tests: its formatter, and its check of test files
 * against its rules, run before they are locked (#9280). Each is left out when the repo has none.
 */
async function repoCommands(ctx: StageContext) {
  const formatCmd = (await ctx.ports.git.detectFormatCmd?.(ctx.repoRoot)) ?? "";
  const rulesCmd = (await ctx.ports.git.detectTestRulesCmd?.(ctx.repoRoot)) ?? "";
  return { ...(formatCmd ? { formatCmd } : {}), ...(rulesCmd ? { rulesCmd } : {}) };
}

/** Tests don't count toward the size limit (ADR-0097), but the review has to see the whole change. */
const MAX_TEST_LINES = 200;
const SIZE_NOTE =
  "Size: a change of at most 150 lines (added plus removed) in 6 files can merge without a person. Lines added to test files don't count, and removed ones do. Stay within that when the requirements allow it: no rewrites beyond them, and extra tests as rows of a table. Never leave out a requirement for it.";

/** A run that opens no pull request has none to keep small enough to merge by itself. */
const sizeRule = (ctx: StageContext) =>
  ctx.opts.noGithub
    ? { maxTestLines: 0, note: "" }
    : { maxTestLines: MAX_TEST_LINES, note: `${SIZE_NOTE} ${HIGH_RISK_NOTE}` };

/**
 * Before any implementation: turns the issue into acceptance tests that fail for the right reason,
 * and commits and locks them. A self-healing build or a resumed run reuses the branch's lock.
 * With an `objection`, an independent reader first decides whether the lock stands.
 */
export async function prepareAcceptance(
  state: PipelineState,
  ctx: StageContext,
  testCmd: string,
  objection = "",
): Promise<Result<PreparedAcceptance, StageFailure>> {
  const mode = modeOf(ctx);
  if (mode === "off") return ok(NOTHING_LOCKED);
  if (!testCmd.trim()) {
    ctx.emit("  ⚠ Acceptance tests skipped: no test command found (set --test-cmd)");
    return ok(NOTHING_LOCKED);
  }
  const res = await ctx.ports.acceptance.prepare({
    repoRoot: ctx.repoRoot,
    mode,
    issueNumber: state.issueNumber,
    goal: state.goal,
    issueBody: state.issueBody,
    testCmd,
    ...(ctx.opts.acceptanceCommand ? { command: ctx.opts.acceptanceCommand } : {}),
    model: ctx.opts.model,
    ...(await repoCommands(ctx)),
    maxTestLines: sizeRule(ctx).maxTestLines,
    ...(objection ? { objection } : {}),
  });
  if (!res.ok) return notLocked(ctx, `acceptance tests could not run: ${res.error.message}`, {});
  const { status, detail, brief, tests, lockFile, log, ...more } = res.value;
  const { replaced = "", verdict = "", ...usage } = more;
  emitLog(ctx, log);
  // The test writer is a separate program, so its cost does not pass through `meteredAgent`.
  await recordUsage(ctx.ports.costs, ctx.opts.model, state.issueNumber, usage);
  if (status === "locked") {
    const said = [brief, sizeRule(ctx).note, decisionBrief(verdict, replaced !== "")]
      .filter(Boolean)
      .join("\n\n");
    return ok({ brief: said, tests, ...blocking(mode, lockFile), replaced, usage });
  }
  if (status === "not_testable") return ok({ ...NOTHING_LOCKED, usage });
  return notLocked(ctx, notRedMessage(detail, mode), usage);
}

function failureFor(res: Result<AcceptanceGateResult, AdapterError>) {
  if (res.ok) {
    if (res.value.status === "failed")
      return res.value.detail || "the locked acceptance tests failed";
    return null;
  }
  return `the acceptance gate could not run: ${res.error.message}`;
}

/** The first part of the test stage: the locked tests, restored byte for byte, must pass. */
export async function runAcceptanceGate(
  state: PipelineState,
  ctx: StageContext,
): Promise<Result<void, AdapterError>> {
  const mode = modeOf(ctx);
  if (mode === "off") return ok(undefined);
  const { repoRoot } = ctx;
  const res = await ctx.ports.acceptance.gate({ repoRoot, mode, issueNumber: state.issueNumber });
  if (res.ok) emitLog(ctx, res.value.log);
  const failure = failureFor(res);
  if (res.ok && res.value.status === "none") ctx.emit("  ○ No locked acceptance tests to run");
  if (failure === null) return ok(undefined);
  if (mode === "enforce") return err({ kind: "failed", message: failure });
  ctx.emit(`  ⚠ ${failure} (warn mode: not blocking)`);
  return ok(undefined);
}
