import { byCodeUnit } from "../../../shared/kernel/order";
import { couldNotRun, parseFailedTests } from "./failed-tests";
import type { LoopOptions } from "./loop-args";
import type { LoopRunState } from "./loop-convergence";
import { quoteField, readField } from "./state-field";
import { objectionRule } from "./test-objection";

/** A literal value: long, with a digit and a letter, and nothing after it that makes it code. */
function assignsLiteralKey(afterName: string): boolean {
  const value = /^["']?\s*[:=](.*)$/.exec(afterName)?.[1]?.trim() ?? "";
  const literal = /^["']?([\w-]{16,})["']?\s*[;,]?$/.exec(value)?.[1] ?? "";
  return /\d/.test(literal) && /[a-z]/i.test(literal);
}

const assignsApiKey = (line: string): boolean =>
  line
    .split(/api[_-]?key/i)
    .slice(1)
    .some(assignsLiteralKey);

const SECRET_PATTERNS: readonly { readonly label: string; readonly re: RegExp }[] = [
  { label: "anthropic or openai key", re: /\bsk-(ant-|proj-)?[\w-]{24,}/ },
  { label: "private key", re: /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  // Not the keys of Amazon's own documentation, which tests of anything like S3 use.
  { label: "aws access key", re: /\bAKIA(?![0-9A-Z]{9}EXAMPLE\b)[0-9A-Z]{16}\b/ },
  { label: "github token", re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { label: "github token", re: /\bgithub_pat_\w{20,}/ },
];

/** Secrets in the lines a diff adds. Removed and unchanged lines are not this change's leak. */
export function detectSecretLeak(diffText: string): readonly string[] {
  const added = diffText.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++ "));
  const hits = SECRET_PATTERNS.filter((p) => added.some((line) => p.re.test(line)));
  const labels = hits.map((p) => p.label);
  if (added.some(assignsApiKey)) labels.unshift("api key leak");
  return [...new Set(labels)];
}

export interface DeletionBlastRadiusVerdict {
  readonly blocked: boolean;
  readonly addedLines: number;
  readonly deletedLines: number;
  readonly threshold: number;
  readonly reason?: string;
}

const DELETION_INTENT_RE = /\b(delete|remove|retire|cleanup|clean up|drop|prune|deprecate)\b/i;

/** Refuses patches that delete far more lines than the task implies (#8950). */
export function evaluateDeletionBlastRadius(
  diffText: string,
  goal = "",
  maxDeletions = 400,
  maxDeleteRatio = 4,
): DeletionBlastRadiusVerdict {
  let addedLines = 0;
  let deletedLines = 0;
  for (const line of diffText.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) addedLines += 1;
    else if (line.startsWith("-") && !line.startsWith("---")) deletedLines += 1;
  }
  const threshold = DELETION_INTENT_RE.test(goal) ? maxDeletions * 3 : maxDeletions;
  const excessive =
    deletedLines > threshold && deletedLines > Math.max(25, addedLines) * maxDeleteRatio;
  if (!excessive) return { blocked: false, addedLines, deletedLines, threshold };
  return {
    blocked: true,
    addedLines,
    deletedLines,
    threshold,
    reason: `blast-radius deletion guard: ${deletedLines} deletions vs ${addedLines} additions exceeds limit ${threshold}`,
  };
}

export interface TestGateDiffVerdict {
  readonly passed: boolean;
  readonly preexisting: boolean;
  readonly newFailures: readonly string[];
  /** The failures that the base has too, when there are no others. */
  readonly oldFailures: readonly string[];
  readonly verdict: "pass" | "preexisting" | "new-failures" | "fail-closed";
}

/** Go names the package and the test, never the file. In the top folder only the module's name is left. */
function isGoPackageOf(suite: string, path: string): boolean {
  const folder = path.split("/").at(-2);
  return folder === undefined || suite.split("/").at(-1) === folder;
}

/**
 * Whether a failing test is in a locked acceptance test, by path or by file name. Go never says the file.
 * The base runs without the locked tests, so a Go test that fails there by name is another one.
 */
function isLockedSuite(test: string, lockedTests: readonly string[]): boolean {
  const suite = /^(\S+?)(?:::| > )/.exec(test)?.[1] ?? test;
  return lockedTests.some((path) => {
    if (path.endsWith("_test.go")) return couldNotRun(test) && isGoPackageOf(suite, path);
    const base = path.slice(path.lastIndexOf("/") + 1);
    // A package of a larger project names its files from its own folder.
    return path === suite || path.endsWith(`/${suite}`) || suite === base.split(".", 1)[0];
  });
}

const gateVerdict = (
  verdict: TestGateDiffVerdict["verdict"],
  found: Partial<Pick<TestGateDiffVerdict, "newFailures" | "oldFailures">> = {},
): TestGateDiffVerdict => ({
  passed: verdict === "pass" || verdict === "preexisting",
  preexisting: verdict === "preexisting",
  newFailures: found.newFailures ?? [],
  oldFailures: found.oldFailures ?? [],
  verdict,
});

/**
 * Differential test gate: fails closed without base commit, ignores strictly pre-existing failures.
 * A locked acceptance test fails on the base by design, so its failure is never pre-existing.
 */
export function evaluateTestGateDiff(
  currentPassed: boolean,
  currentOutput: string,
  baseOutput: string | null,
  hasBaseCommit: boolean,
  lockedTests: readonly string[] = [],
): TestGateDiffVerdict {
  if (currentPassed) return gateVerdict("pass");
  if (!hasBaseCommit || baseOutput === null) return gateVerdict("fail-closed");
  const { names, complete } = parseFailedTests(currentOutput);
  if (!complete) return gateVerdict("fail-closed");
  const base = parseFailedTests(baseOutput).names;
  const current = [...names].sort(byCodeUnit);
  const added = current.filter((s) => !base.has(s) || isLockedSuite(s, lockedTests));
  return added.length === 0
    ? gateVerdict("preexisting", { oldFailures: current })
    : gateVerdict("new-failures", { newFailures: added });
}

export function renderLoopStateMarkdown(
  state: LoopRunState,
  nowIso: string,
  logEntries: readonly string[],
): string {
  return [
    "---",
    `run_id: "${state.runId}"`,
    `goal: ${quoteField(state.goal)}`,
    `status: ${state.status}`,
    `iteration: ${state.iteration}`,
    `max_iterations: ${state.maxIterations}`,
    `consecutive_failures: ${state.consecutiveFailures}`,
    `total_commits: ${state.totalCommits}`,
    `loop_start_commit: "${state.loopStartCommit}"`,
    `updated_at: ${nowIso}`,
    "---",
    "",
    "## Log",
    ...logEntries,
    "",
  ].join("\n");
}

export interface ParsedLoopState {
  readonly runId?: string;
  readonly goal?: string;
  readonly status?: string;
  readonly iteration?: number;
  readonly maxIterations?: number;
  readonly consecutiveFailures?: number;
  readonly totalCommits?: number;
  readonly loopStartCommit?: string;
}

export function parseLoopStateMarkdown(md: string): ParsedLoopState {
  const get = (key: string): string | undefined => readField(md, key)?.trim() || undefined;
  const num = (key: string): number | undefined => {
    const v = get(key);
    return v !== undefined && /^\d+$/.test(v) ? Number(v) : undefined;
  };
  return {
    runId: get("run_id"),
    goal: get("goal"),
    status: get("status"),
    iteration: num("iteration"),
    maxIterations: num("max_iterations"),
    consecutiveFailures: num("consecutive_failures"),
    totalCommits: num("total_commits"),
    loopStartCommit: get("loop_start_commit"),
  };
}

export interface LoopPromptContext {
  readonly testFeedback: string;
  readonly stucknessHint: string;
  readonly gitStatus: string;
  readonly recentLog: string;
  readonly dodContent: string;
  readonly batsBlock?: string;
  readonly explorerPacket?: string;
  readonly foldedMemory?: string;
}

/**
 * What a builder runs itself. One that was told to run the full check spent most of its time on
 * failures of the sandbox, twice where it also ran a copy of the base (ADR-0092).
 */
const TEST_SCOPE_RULE =
  "Run the tests of what you changed, and the repository's quick checks such as types and lint. Do not run a full CI check, or a whole test suite that takes longer than a minute, and do not run them on a copy of the base to compare: the tests run again after you, and parts of a full check cannot pass in this shell. This holds also where the goal, the plan, the definition of done or the repository's guide asks for them; such an item is not yours to meet, so say only that it was left to the checks after you.";

/** Builds the trusted instruction prompt for one build-loop iteration. */
export function buildLoopPrompt(
  opts: LoopOptions,
  state: LoopRunState,
  ctx: LoopPromptContext,
): string {
  const parts = [
    `# Continuous Build Loop — Iteration ${state.iteration + 1}/${state.maxIterations}`,
    "",
    "## Instructions",
    "Work toward completing the goal provided in the data section below.",
    "Your shell has no network. Stage files by name: the sandbox adds placeholder files such as `.bashrc` and `.gitconfig` that `git add -A` cannot add, so ignore them in `git status`.",
    TEST_SCOPE_RULE,
    "Make incremental, tested commits. When the goal is fully achieved and the tests you ran pass, output `LOOP_COMPLETE` on a line of its own.",
    "If the goal was already met before you changed anything, change nothing: confirm it with the tests, then output one line `ALREADY_DONE: <evidence>` naming the file:line or commit that already does it.",
    ...objectionRule(opts.lockedTests),
  ];
  if (ctx.batsBlock) parts.push("", "## Budget & Execution Status (BATS)", ctx.batsBlock);
  if (ctx.explorerPacket) parts.push("", "## Repository Localization Packet", ctx.explorerPacket);
  if (ctx.foldedMemory) parts.push("", "## Working Memory (Trajectory-Folded)", ctx.foldedMemory);
  if (ctx.testFeedback) parts.push("", "## Previous Test Output", ctx.testFeedback);
  if (ctx.stucknessHint) parts.push("", "## Stuckness Warning", ctx.stucknessHint);
  if (ctx.gitStatus) parts.push("", "## Working Tree Status", ctx.gitStatus);
  if (ctx.recentLog) parts.push("", "## Recent Commits", ctx.recentLog);
  if (opts.audit) {
    parts.push(
      "",
      "## Self-Audit Checklist",
      "- Verify every requirement in the goal is implemented",
      "- Verify tests pass and no secrets or debug leftovers remain",
    );
  }
  if (ctx.dodContent) parts.push("", "## Definition of Done", ctx.dodContent);
  return parts.join("\n");
}
