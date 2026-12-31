/** The build loop's test gate: the project's tests and the locked acceptance tests, each iteration. */
import type { LoopOptions } from "../domain/loop-args";
import type { LoopRunState } from "../domain/loop-convergence";
import { evaluateTestGateDiff, type TestGateDiffVerdict } from "../domain/loop-state";
import { isNoVerdict, noVerdictLabel, whyNoVerdict } from "../domain/no-verdict";
import type { LoopPorts } from "../loop-ports";

// 30 min, as in the pipeline's test stage: a 2 min cap failed every iteration of a repo whose
// suite takes longer, and the loop read that as a stuck build (#9060).
const TEST_TIMEOUT_MS = 1_800_000;
/** For one locked test file, as in the test stage. */
const LOCKED_TIMEOUT_MS = 300_000;
const PASS_VERDICT: TestGateDiffVerdict = {
  passed: true,
  preexisting: false,
  newFailures: [],
  oldFailures: [],
  verdict: "pass",
};

export interface TestGateOutcome {
  readonly passed: boolean;
  readonly output: string;
  /** How much of the test output the agent does not get to see. */
  readonly cutChars?: number;
  readonly verdict: TestGateDiffVerdict;
  /** The tests that this change broke or has yet to pass. Empty when a failing run names none. */
  readonly failing: readonly string[];
  readonly evidenceJson: string;
}

interface GateRun {
  readonly cmd: string;
  readonly output: string;
  readonly cutChars?: number;
  readonly outcome: TestGateDiffVerdict;
  /** Why it says nothing about the change; null when it ran to its end. */
  readonly noResult?: string | null;
}

function failingOf(runs: readonly GateRun[]): readonly string[] {
  const failed = runs.filter((r) => !r.outcome.passed);
  if (failed.some((r) => r.outcome.newFailures.length === 0)) return [];
  return [...new Set(failed.flatMap((r) => r.outcome.newFailures))];
}

const evidenceOf = ({ cmd, outcome, noResult }: GateRun) => ({
  cmd,
  passed: outcome.passed,
  preexisting: outcome.preexisting,
  new_failures: outcome.newFailures,
  verdict: outcome.verdict,
  ...(noResult ? { no_result: noResult } : {}),
});

function selectPrimaryTestCmd(opts: LoopOptions, iteration: number): string {
  if (!opts.fastTestCmd) return opts.testCmd;
  if (iteration % opts.fastTestInterval === 0 || iteration === opts.maxIterations) {
    return opts.testCmd || opts.fastTestCmd;
  }
  return opts.fastTestCmd;
}

async function runSingleTestCmd(
  ports: LoopPorts,
  repoRoot: string,
  cmd: string,
  baseSha: string,
  lockedTests: readonly string[],
): Promise<GateRun> {
  const res = await ports.commands.run(cmd, repoRoot, TEST_TIMEOUT_MS);
  const passed = res.ok && res.value.passed;
  const output = res.ok ? res.value.tail : res.error.message;
  if (passed) return { cmd, output, outcome: PASS_VERDICT };
  const noResult = res.ok ? whyNoVerdict(res.value) : "the command could not be run";
  const hasBase = Boolean(baseSha);
  const baseOutput =
    !noResult && hasBase && ports.git.runBaseTests
      ? await ports.git.runBaseTests(repoRoot, baseSha, cmd, lockedTests)
      : null;
  const all = res.ok ? (res.value.output ?? output) : output;
  const outcome = evaluateTestGateDiff(
    false,
    noResult ? "" : all,
    baseOutput,
    hasBase,
    lockedTests,
  );
  return { cmd, output, outcome, noResult, cutChars: Math.max(0, all.length - output.length) };
}

function tagFor(verdict: TestGateDiffVerdict) {
  if (verdict.preexisting) return "[PRE-EXISTING]";
  if (verdict.verdict === "new-failures")
    return `[NEW FAILURES: ${verdict.newFailures.join(", ")}]`;
  return "";
}

function formatGateLine({ outcome, output, noResult }: GateRun): string {
  const tag = noResult ? noVerdictLabel(noResult) : tagFor(outcome);
  return `${tag} ${output}`.trim();
}

/**
 * The project's test command may leave the locked acceptance tests out (shipwright's own runs only the
 * bash suites). In a replay of #9222 the loop then took two failing ones for passed, and did not hear
 * the engineer, who objected to them. Null when nothing is locked.
 */
async function runLockedTests(
  opts: LoopOptions,
  repoRoot: string,
  ports: LoopPorts,
): Promise<GateRun | null> {
  if (!opts.lockFile || !ports.lockedTests) return null;
  const cmd = "locked acceptance tests";
  const res = await ports.lockedTests.runLocked(repoRoot, opts.lockFile, LOCKED_TIMEOUT_MS);
  if (res.ok && res.value.passed) return { cmd, output: res.value.output, outcome: PASS_VERDICT };
  const outcome: TestGateDiffVerdict = {
    passed: false,
    preexisting: false,
    newFailures: opts.lockedTests,
    oldFailures: [],
    verdict: res.ok ? "new-failures" : "fail-closed",
  };
  const output = res.ok ? res.value.output : `${cmd} could not run: ${res.error.message}`;
  return { cmd, output, outcome, noResult: res.ok ? null : "they could not be run" };
}

/** Runs the test commands and the locked acceptance tests, and records structured test evidence. */
export async function runLoopTestGate(
  opts: LoopOptions,
  state: LoopRunState,
  repoRoot: string,
  ports: LoopPorts,
): Promise<TestGateOutcome> {
  const cmds = [selectPrimaryTestCmd(opts, state.iteration), ...opts.additionalTestCmds].filter(
    Boolean,
  );
  const runs: GateRun[] = [];
  for (const cmd of cmds) {
    runs.push(
      await runSingleTestCmd(ports, repoRoot, cmd, state.loopStartCommit, opts.lockedTests),
    );
  }
  const locked = await runLockedTests(opts, repoRoot, ports);
  // Passing locked tests need no line: a pre-existing failure stays the last word on the suite.
  if (locked && (!locked.outcome.passed || runs.length === 0)) runs.push(locked);
  const verdict = runs.at(-1)?.outcome;
  if (!verdict) {
    return { passed: true, output: "", verdict: PASS_VERDICT, failing: [], evidenceJson: "[]" };
  }
  const evidenceJson = JSON.stringify(runs.map(evidenceOf));
  await ports.artifacts.write(
    `${repoRoot}/.claude/loop-logs/test-evidence-iter-${state.iteration}.json`,
    evidenceJson,
  );
  return {
    passed: runs.every((r) => r.outcome.passed),
    output: runs.map(formatGateLine).join("\n"),
    cutChars: runs.reduce((sum, r) => sum + (r.cutChars ?? 0), 0),
    verdict,
    failing: failingOf(runs),
    evidenceJson,
  };
}

/** Enough to see which test failed and why; the agent gets the whole output. */
const SHOWN_TEST_LINES = 8;

function testFailure(output: string): string {
  const lines = output.trim().split("\n").slice(-SHOWN_TEST_LINES);
  const said = isNoVerdict(output) ? "The tests gave no result" : "Tests failed";
  return [`  ✗ ${said}:`, ...lines.map((l) => `    ${l}`)].join("\n");
}

type GateOutput = Pick<TestGateOutcome, "passed" | "output" | "cutChars">;

interface Feedback {
  testFeedback: string;
  cutChars?: number;
  readonly emit: (line: string) => void;
}

/** What the engineer reads next about its tests: nothing when they pass. */
export function noteTestFeedback({ passed, output, cutChars }: GateOutput, to: Feedback): void {
  to.testFeedback = passed ? "" : output;
  to.cutChars = passed ? 0 : cutChars;
  if (!passed) to.emit(testFailure(output));
}
