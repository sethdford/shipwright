import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok } from "../../../shared/kernel/result";
import { parseFailedTests } from "../domain/failed-tests";
import { evaluateTestGateDiff } from "../domain/loop-state";
import { didNotStart, noVerdictLabel, whyNoVerdict } from "../domain/no-verdict";
import type { PipelineState } from "../domain/pipeline-types";
import { stageCount } from "../domain/stage-settings";
import { PASSES_ALONE } from "../domain/test-file-of";
import { describeCoverage, readCoverage, readTestCounts } from "../domain/test-report";
import type { CommandOutcome } from "../ports";
import { passByThemselves } from "./pipeline-retest";
import { brokenRulesNote } from "./pipeline-rules";
import { runAcceptanceGate } from "./pipeline-stage-acceptance";
import type { StageContext, StageResult } from "./pipeline-stage-intake";
import { tryJsonObject } from "./pipeline-stage-pcc";
import { resolvePipelineTestCmd } from "./pipeline-test-cmd";

// 30 min: real suites (this repo's bash suites take ~6 min) never fit the old 3 min.
export const TEST_TIMEOUT_MS = 1_800_000;

const fullOutput = (o: CommandOutcome): string => o.output ?? o.tail;

/**
 * What the tests print on the commit where the branch left its base; null when that is unknown. A run
 * asks once: after a repair it is still the same commit, and a slow suite can take twenty minutes.
 */
async function testsOnBase(state: PipelineState, ctx: StageContext, cmd: string) {
  const { git, artifacts } = ctx.ports;
  const base = await git.forkPoint?.(ctx.repoRoot, state.baseBranch);
  if (!base) return null;
  const file = `${ctx.repoRoot}/.claude/pipeline-artifacts/base-tests.json`;
  const key = [state.runId, base, cmd].join(" ");
  const raw = await artifacts.read(file);
  const kept = tryJsonObject(raw.ok ? raw.value : undefined);
  if (kept?.key === key && typeof kept.output === "string") return kept.output;
  const ran = await runOnBase(base, ctx, cmd);
  const output = ran && !whyNoVerdict(ran) ? fullOutput(ran) : null;
  if (output !== null) await artifacts.write(file, JSON.stringify({ key, output }));
  return output;
}

async function runOnBase(
  base: string,
  ctx: StageContext,
  cmd: string,
): Promise<CommandOutcome | null> {
  const { handoff, commands } = ctx.ports;
  const clone = await handoff.prepare(ctx.repoRoot, base);
  if (!clone.ok) return null;
  try {
    // Without the installed packages every test fails there, so every failure would look old.
    await handoff.linkDependencies?.(ctx.repoRoot, clone.value);
    const res = await commands.run(cmd, clone.value, TEST_TIMEOUT_MS);
    return res.ok ? res.value : null;
  } finally {
    await handoff.cleanup(clone.value);
  }
}

/**
 * Compares a failed test run with the base, by the build loop's own rule: only a failure that is
 * named, and that the base has too, is an old one. Anything unclear counts as new.
 */
export async function compareWithBase(
  state: PipelineState,
  ctx: StageContext,
  cmd: string,
  outcome: CommandOutcome,
): Promise<{ readonly old: readonly string[]; readonly added: readonly string[] }> {
  if (whyNoVerdict(outcome)) return { old: [], added: [] };
  const base = await testsOnBase(state, ctx, cmd);
  const v = evaluateTestGateDiff(false, fullOutput(outcome), base, base !== null);
  return { old: v.oldFailures, added: v.newFailures };
}

/** The checkout holds the change here, so a new failure can be asked again by itself. */
async function judgeFailures(
  state: PipelineState,
  ctx: StageContext,
  cmd: string,
  outcome: CommandOutcome,
) {
  const judged = await compareWithBase(state, ctx, cmd, outcome);
  if (!(await passByThemselves(judged.added, cmd, state.baseBranch, ctx))) return judged;
  const all = [...parseFailedTests(fullOutput(outcome)).names];
  const mark = (name: string) => (judged.added.includes(name) ? `${name} ${PASSES_ALONE}` : name);
  return { old: all.map(mark), added: [] };
}

function emitOldFailures(old: readonly string[], base: string, ctx: StageContext): void {
  if (old.length === 0) return;
  ctx.emit(
    `  ⚠ ${old.length} failing test(s) already fail on ${base} or pass by themselves; not blocking:`,
  );
  for (const name of old.slice(0, 20)) ctx.emit(`    ${name}`);
}

function failure(tail: string, cmd: string, added: readonly string[], base: string) {
  const news = added.length > 0 ? `\nNot failing on ${base}: ${added.join(", ")}` : "";
  const message = (tail || `Test command failed: ${cmd}`) + news;
  return err<AdapterError>({ kind: "failed", message });
}

/** Without the label the agent takes it for a failing test. When the base cannot start them either, no repair of the change helps. */
async function withoutResult(
  state: PipelineState,
  ctx: StageContext,
  cmd: string,
  o: CommandOutcome,
  why: string,
) {
  const message = `${noVerdictLabel(why)} ${cmd}\n${o.tail}`;
  const base = didNotStart(o)
    ? await ctx.ports.git.forkPoint?.(ctx.repoRoot, state.baseBranch)
    : null;
  const there = base ? await runOnBase(base, ctx, cmd) : null;
  const nothingToRepair = there !== null && didNotStart(there);
  const hint = `The tests cannot start on ${state.baseBranch} either: install what they need, or set the test command.`;
  return err({
    ...{ kind: "failed" as const, nothingToRepair },
    message: nothingToRepair ? `${message}\n${hint}` : message,
  });
}

/** What the tests printed about themselves, for `shipwright regression` and the dashboard. */
const resultsJson = (command: string, output: string): string =>
  JSON.stringify({ command, summary: readTestCounts(output), coverage: readCoverage(output) });

/** What is known in seconds, before a suite that can take twenty minutes. */
async function checkFirst(state: PipelineState, ctx: StageContext) {
  const locked = await runAcceptanceGate(state, ctx);
  if (!locked.ok) return locked;
  const message = await brokenRulesNote(state, ctx);
  return message ? err<AdapterError>({ kind: "failed", message }) : locked;
}

export async function runTest(state: PipelineState, ctx: StageContext): Promise<StageResult> {
  const cmd = await resolvePipelineTestCmd(state, ctx);
  const artDir = `${ctx.repoRoot}/.claude/pipeline-artifacts`;
  const log = (text: string) => ctx.ports.artifacts.write(`${artDir}/test-results.log`, text);
  if (!cmd.trim()) {
    const msg = "No test command configured or detected — refusing false-positive test pass";
    await log(`${msg}\n`);
    return err({ kind: "failed", message: msg });
  }
  const locked = await checkFirst(state, ctx);
  if (!locked.ok) {
    await log(`${locked.error.message}\n`);
    return locked;
  }
  const res = await ctx.ports.commands.run(cmd, ctx.repoRoot, TEST_TIMEOUT_MS);
  if (!res.ok) return res;
  const { passed, tail } = res.value;
  await log(`${tail}\n`);
  const output = fullOutput(res.value);
  await ctx.ports.artifacts.write(`${artDir}/test-results.json`, resultsJson(cmd, output));
  const coverage = describeCoverage(output, stageCount(state, "test", "coverage_min", 0));
  const { old, added } = passed
    ? { old: [], added: [] }
    : await judgeFailures(state, ctx, cmd, res.value);
  await ctx.ports.artifacts.write(
    `${artDir}/coverage-summary.json`,
    JSON.stringify({ passed, command: cmd, issue: state.issueNumber, oldFailures: old, coverage }),
  );
  if (coverage) ctx.emit(`  Coverage: ${coverage}`);
  const noResult = whyNoVerdict(res.value);
  if (noResult) return withoutResult(state, ctx, cmd, res.value, noResult);
  if (!passed && old.length === 0) return failure(tail, cmd, added, state.baseBranch);
  emitOldFailures(old, state.baseBranch, ctx);
  return ok({ updates: { lastTestCommand: cmd, testsPassed: true, oldFailures: old, coverage } });
}
