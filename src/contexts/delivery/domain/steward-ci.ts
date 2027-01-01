/**
 * CI triage for the PR steward (ADR-0017): which failed checks are the change's fault and worth a
 * fix round, which are infrastructure (rerun once, never "fixed" by editing code), and which also
 * fail on the base commit (not this PR's doing). Pure: check runs and log text come in as data.
 */

export type CheckState = "pending" | "passed" | "failed" | "neutral";

/** One check run (or commit status) on a commit, as GitHub reports it. */
export interface CheckRun {
  readonly name: string;
  /** queued | in_progress | completed (commit statuses map pending/success/failure onto these). */
  readonly status: string;
  /** success | failure | neutral | cancelled | skipped | timed_out | action_required | stale | startup_failure | null */
  readonly conclusion: string | null;
  /** The Actions job id when the check is an Actions job (logs and rerun); otherwise null. */
  readonly jobId: number | null;
  /** The app that reported it (github-actions, a status context, ...): two apps may share a name. */
  readonly app?: string;
}

export type FailureKind = "code" | "infra" | "baseline";

export interface CheckFailure {
  readonly name: string;
  readonly kind: FailureKind;
  readonly jobId: number | null;
  /** Stable across rounds while the same error repeats: "<check>: <last error line, normalized>". */
  readonly signature: string;
  /** The log lines that explain the failure (empty when no log could be read). */
  readonly excerpt: string;
  /** Why the job log could not be read; the excerpt is empty then. */
  readonly unread?: string;
}

const FAILED = new Set(["failure", "timed_out", "startup_failure"]);
/**
 * GitHub runs Copilot's reviewer as a check of its own. It fails when Copilot could not review, for example
 * at its rate limit, which says nothing about the code. What Copilot finds arrives as review comments.
 */
const REVIEWER_CHECKS = new Set(["copilot-pull-request-reviewer"]);
const NEUTRAL = new Set(["success", "neutral", "skipped"]);

export function checkState(run: CheckRun): CheckState {
  if (run.status !== "completed") return "pending";
  // action_required: a workflow waits for someone's approval. No fix round can do that, so it
  // holds the PR like a running check until the stage times out.
  if (run.conclusion === null || run.conclusion === "action_required") return "pending";
  if (NEUTRAL.has(run.conclusion)) return run.conclusion === "success" ? "passed" : "neutral";
  // cancelled and stale: superseded or stopped by someone; neither proves the code wrong.
  if (run.conclusion === "cancelled" || run.conclusion === "stale") return "neutral";
  return FAILED.has(run.conclusion) && !REVIEWER_CHECKS.has(run.name) ? "failed" : "neutral";
}

/** Runner-level signals that mean the Actions runner failed, not test output or code. */
const INFRA_PATTERNS: readonly RegExp[] = [
  /^##\[error\]The runner has received a shutdown signal/i,
  /^##\[error\]Lost communication with the server/i,
  /^##\[error\]No space left on device/i,
  /^##\[error\]The operation was canceled/i,
  /^##\[error\]The job was not started because/i,
  /^##\[error\]The job running on runner .* has exceeded the maximum execution time/i,
  /^(?:Error:\s*)?The runner has received a shutdown signal\.?$/i,
  /^(?:Error:\s*)?Lost communication with the server\.?$/i,
  /^The job was not started because\b/i,
  /^The job running on runner .* has exceeded the maximum execution time\b/i,
];

export function isInfraLog(log: string): boolean {
  return cleanLog(log).some((line) => INFRA_PATTERNS.some((p) => p.test(line)));
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escapes are what this strips
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
const STAMP = /^\d{4}-\d\d-\d\dT[\d:.]+Z\s?/;

/**
 * Actions log lines without timestamps, colour codes, or the step scripts and environment that
 * Actions echoes inside each `##[group]Run …` block: those quote the workflow's own text ("token
 * not set", "failed"), which would otherwise read as the failure.
 */
export function cleanLog(log: string): string[] {
  const out: string[] = [];
  // Lines of an echoed step script, held until ##[endgroup] confirms it. A group the log never
  // closes (a test can print the opener) is kept, so it cannot hide the rest of the log.
  let held: string[] | null = null;
  for (const raw of log.replace(/\r\n?/g, "\n").split("\n")) {
    const l = raw.replace(STAMP, "").replace(ANSI, "").trimEnd();
    if (l.startsWith("##[group]Run ")) {
      if (held) out.push(...held);
      held = [l];
    } else if (held && l.startsWith("##[endgroup]")) held = null;
    else if (held) held.push(l);
    else out.push(l);
  }
  if (held) out.push(...held);
  return out;
}

const ERROR_LINE =
  /##\[error\]|\berror\b|\bfail(ed|ure|ing)?\b|✗|✘|\bassert|exception|traceback|panic|not ok \d|expected .* (to|but)/i;
/** A test that passed, whatever its name says: "(pass) an error is shown" explains no failure. */
const PASSED_LINE = /^\s*(?:\(pass\)|✓|✔|ok \d|--- PASS|PASS\b)/;
const isErrorLine = (line: string): boolean => ERROR_LINE.test(line) && !PASSED_LINE.test(line);
const NOISE = /^(##\[(group|endgroup)\]|\s*$)/;
/** The runner's closing line says nothing about which error it was. */
const GENERIC = /process completed with exit code \d+/i;

/**
 * The lines around errors, at most `maxLines` lines and `maxChars` characters, newest errors kept
 * (the end of a log is where the failure is). Falls back to the log's tail.
 */
export function failureExcerpt(log: string, maxLines = 80, maxChars = 6000): string {
  const lines = cleanLog(log).filter((l) => !NOISE.test(l));
  const keep = new Set<number>();
  lines.forEach((l, i) => {
    if (!isErrorLine(l)) return;
    for (let j = Math.max(0, i - 3); j <= Math.min(lines.length - 1, i + 3); j++) keep.add(j);
  });
  const picked = keep.size > 0 ? [...keep].sort((a, b) => a - b).map((i) => lines[i] ?? "") : lines;
  const tail = picked.slice(-maxLines).join("\n");
  return tail.length > maxChars ? tail.slice(tail.length - maxChars) : tail;
}

function normalizeErrorLine(line: string): string {
  return line
    .replace(/\b[0-9a-f]{7,40}\b/gi, "#")
    .replace(/\d+(\.\d+)?/g, "N")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

/** Stable `(app, check name)` key so checks from different apps never collide. */
export function checkKey(run: Pick<CheckRun, "app" | "name">): string {
  return `${run.app ?? ""}\u0000${run.name}`;
}

/** Every normalized error line in `log` (used to compare head failures against base failures). */
export function failureSignatures(log: string): Set<string> {
  const out = new Set<string>();
  for (const line of cleanLog(log)) {
    if (!isErrorLine(line) || NOISE.test(line) || GENERIC.test(line)) continue;
    const norm = normalizeErrorLine(line);
    if (norm.length > 0) out.add(norm);
  }
  return out;
}

/**
 * "<check>: <last error line>", numbers and hashes blurred. The last one, like the excerpt: an
 * early harmless "error" line would make every round look the same and stop the steward early.
 */
export function failureSignature(name: string, log: string): string {
  const errors = cleanLog(log).filter((l) => isErrorLine(l) && !NOISE.test(l) && !GENERIC.test(l));
  const last = errors[errors.length - 1] ?? "";
  return `${name}: ${normalizeErrorLine(last)}`;
}

export interface FailedCheckInput {
  readonly run: CheckRun;
  /** The job log, or "" when it could not be read. */
  readonly log: string;
  readonly unread?: string;
}

/** Maps `checkKey(run)` on the base commit to the normalized failure signatures observed there. */
export type BaseFailures = ReadonlyMap<string, ReadonlySet<string>>;

function isBaselineFailure(run: CheckRun, log: string, base: BaseFailures): boolean {
  const baseSigs = base.get(checkKey(run));
  if (!baseSigs || baseSigs.size === 0) return false;
  const headSigs = failureSignatures(log);
  if (headSigs.size === 0) return false;
  for (const sig of headSigs) if (!baseSigs.has(sig)) return false;
  return true;
}

function kindFor(run: CheckRun, log: string, baseFailures: BaseFailures): FailureKind {
  if (isBaselineFailure(run, log, baseFailures)) return "baseline";
  if (
    run.conclusion === "timed_out" ||
    run.conclusion === "startup_failure" ||
    isInfraLog(failureExcerpt(log))
  )
    return "infra";
  return "code";
}

/**
 * Classifies each failed check. `baseFailures` maps `(app, check name)` on the base commit to its
 * failure signatures: a head failure is only excused as baseline when every failure signature in
 * the head log was already present in the base log for the same app and check name.
 */
export function triageFailures(
  failed: readonly FailedCheckInput[],
  baseFailures: BaseFailures,
): CheckFailure[] {
  return failed.map(({ run, log, unread }) => {
    const kind: FailureKind = kindFor(run, log, baseFailures);
    return {
      name: run.name,
      kind,
      jobId: run.jobId,
      signature: failureSignature(run.name, log),
      excerpt: failureExcerpt(log),
      ...(unread ? { unread } : {}),
    };
  });
}

export interface ChecksSummary {
  readonly total: number;
  readonly pending: number;
  readonly passed: number;
  readonly failed: number;
}

/**
 * One run per (app, check name): the first GitHub listed (it lists the newest first). Keyed by app
 * too, so a passing check from one app cannot hide a failing one with the same name from another.
 */
export function latestRuns(runs: readonly CheckRun[]): CheckRun[] {
  const latest = new Map<string, CheckRun>();
  for (const r of runs) {
    const key = checkKey(r);
    if (!latest.has(key)) latest.set(key, r);
  }
  return [...latest.values()];
}

/** Counts by state, one run per check name. */
export function summarizeChecks(runs: readonly CheckRun[]): ChecksSummary {
  const states = latestRuns(runs).map(checkState);
  const count = (s: CheckState) => states.filter((x) => x === s).length;
  return {
    total: states.length,
    pending: count("pending"),
    passed: count("passed"),
    failed: count("failed"),
  };
}
