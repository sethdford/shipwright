import { byCodeUnit } from "../../../shared/kernel/order";
import type { LoopOptions } from "./loop-args";
import type { LoopRunState } from "./loop-convergence";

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
  { label: "aws access key", re: /\bAKIA[0-9A-Z]{16}\b/ },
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
  readonly verdict: "pass" | "preexisting" | "new-failures" | "fail-closed";
}

function parseFailedSuites(output: string): Set<string> {
  const suites = new Set<string>();
  for (const line of output.split("\n")) {
    const m = /^\s*✗\s+([A-Za-z0-9._/-]+)/.exec(line);
    if (m?.[1]) suites.add(m[1]);
  }
  return suites;
}

/** Whether a failing suite is a locked acceptance test, by path or by file name. */
function isLockedSuite(suite: string, lockedTests: readonly string[]): boolean {
  return lockedTests.some((path) => {
    const base = path.slice(path.lastIndexOf("/") + 1);
    return suite === path || suite === base || suite === base.split(".", 1)[0];
  });
}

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
  if (currentPassed) {
    return { passed: true, preexisting: false, newFailures: [], verdict: "pass" };
  }
  if (!hasBaseCommit || baseOutput === null) {
    return { passed: false, preexisting: false, newFailures: [], verdict: "fail-closed" };
  }
  const current = parseFailedSuites(currentOutput);
  const base = parseFailedSuites(baseOutput);
  if (current.size === 0) {
    return { passed: false, preexisting: false, newFailures: [], verdict: "fail-closed" };
  }
  const added = [...current]
    .filter((s) => !base.has(s) || isLockedSuite(s, lockedTests))
    .sort(byCodeUnit);
  if (added.length === 0) {
    return { passed: true, preexisting: true, newFailures: [], verdict: "preexisting" };
  }
  return { passed: false, preexisting: false, newFailures: added, verdict: "new-failures" };
}

export function renderLoopStateMarkdown(
  state: LoopRunState,
  nowIso: string,
  logEntries: readonly string[],
): string {
  return [
    "---",
    `run_id: "${state.runId}"`,
    `goal: "${state.goal.replaceAll('"', '\\"')}"`,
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
  const get = (key: string): string | undefined => {
    const m = new RegExp(`^${key}:\\s*"?([^"\\n]+)"?\\s*$`, "m").exec(md);
    return m?.[1]?.trim();
  };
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
    "Make incremental, tested commits. When the goal is fully achieved and all tests pass, output `LOOP_COMPLETE`.",
    "If the goal was already met before you changed anything, change nothing: confirm it with the tests, then output one line `ALREADY_DONE: <evidence>` naming the file:line or commit that already does it.",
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
