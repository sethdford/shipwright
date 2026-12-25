import { byCodeUnit } from "../../../shared/kernel/order";
import { type DaemonEvent, doraGrade } from "./daemon-metrics";

export interface PatrolFinding {
  readonly check:
    | "recurring-failure"
    | "dora-degradation"
    | "untested-scripts"
    | "retry-exhaustion";
  readonly title: string;
  readonly body: string;
  readonly labels: readonly string[];
  /** What it is about, without the numbers that change from day to day. */
  readonly about: string;
  /**
   * Unix seconds from which on there is enough evidence for the finding. When its earlier issue was
   * closed before, the problem came back. 0 when the finding says nothing about time.
   */
  readonly provenFrom: number;
}

/** An issue that an earlier patrol filed, as GitHub shows it now. */
export interface FiledFinding {
  readonly about: string;
  /** Unix seconds; null while the issue is open. */
  readonly closedAt: number | null;
}

/** No second issue while the first is open, nor for what a person has closed and is still the same. */
export function deservesIssue(finding: PatrolFinding, earlier: FiledFinding | null): boolean {
  if (!earlier) return true;
  if (earlier.closedAt === null) return false;
  if (finding.provenFrom > 0) return finding.provenFrom > earlier.closedAt;
  return finding.about !== earlier.about;
}

export interface RecurringFailureEntry {
  readonly pattern: string;
  readonly stage: string;
  readonly seenCount: number;
  /** Unix seconds of the last time that each issue met it, the newest first. */
  readonly seenAt: readonly number[];
}

export interface PatrolSummary {
  readonly findings: readonly PatrolFinding[];
  readonly issuesCreated: number;
  readonly dryRun: boolean;
}

/** Builds the comma-separated/array labels for a patrol-created issue. */
export function patrolBuildLabels(
  patrolLabel: string,
  checkLabel: string,
  autoWatch: boolean,
  watchLabel: string,
): string[] {
  const labels = [patrolLabel, checkLabel];
  if (autoWatch && watchLabel.trim()) labels.push(watchLabel.trim());
  return labels;
}

/** Detects recurring failure patterns exceeding `threshold` occurrences. */
export function evaluateRecurringFailures(
  failures: readonly RecurringFailureEntry[],
  threshold: number,
  labels: readonly string[],
): PatrolFinding[] {
  return failures
    .filter((f) => f.seenCount >= threshold && f.pattern.trim().length > 0)
    .map((f) => ({
      check: "recurring-failure",
      title: `[Patrol] Recurring failure in ${f.stage}: ${f.pattern.slice(0, 72)}`,
      body: `Failure pattern \`${f.pattern}\` occurred ${f.seenCount} times in stage \`${f.stage}\` (threshold: ${threshold}).`,
      labels,
      about: `${f.stage}: ${f.pattern}`,
      provenFrom: f.seenAt[threshold - 1] ?? 0,
    }));
}

function epochOf(e: DaemonEvent): number {
  if (typeof e.tsEpoch === "number") return e.tsEpoch;
  return e.ts ? Math.floor(Date.parse(e.ts) / 1000) : 0;
}

/** Detects DORA change-failure-rate degradation comparing previous vs current 7-day windows. */
export function evaluateDoraDegradation(
  events: readonly DaemonEvent[],
  nowEpochSec: number,
  labels: readonly string[],
): PatrolFinding | null {
  const completed = events.filter((e) => e.type === "pipeline.completed");
  const curStart = nowEpochSec - 7 * 86400;
  const prevStart = nowEpochSec - 14 * 86400;
  const cur = completed.filter((e) => epochOf(e) >= curStart);
  const prev = completed.filter((e) => {
    const t = epochOf(e);
    return t >= prevStart && t < curStart;
  });
  if (cur.length < 3 || prev.length < 3) return null;
  const curCfr = (cur.filter((e) => e.result === "failure").length / cur.length) * 100;
  const prevCfr = (prev.filter((e) => e.result === "failure").length / prev.length) * 100;
  const curGrade = doraGrade("cfr", curCfr);
  const prevGrade = doraGrade("cfr", prevCfr);
  if (curCfr <= prevCfr + 10 || curGrade === prevGrade) return null;
  return {
    check: "dora-degradation",
    title: `[Patrol] DORA CFR degraded from ${prevGrade} (${prevCfr.toFixed(1)}%) to ${curGrade} (${curCfr.toFixed(1)}%)`,
    body: `Change failure rate regressed over the last 7 days (${curCfr.toFixed(1)}% vs ${prevCfr.toFixed(1)}% in the prior week).`,
    labels,
    about: "change failure rate",
    provenFrom: curStart,
  };
}

/** Finds `sw-*.sh` scripts without a matching `sw-*-test.sh` suite. */
export function evaluateUntestedScripts(
  scriptFileNames: readonly string[],
  labels: readonly string[],
): PatrolFinding | null {
  const all = new Set(scriptFileNames);
  const untested = scriptFileNames
    .filter((name) => /^sw-[a-z0-9-]+\.sh$/.test(name) && !name.endsWith("-test.sh"))
    .filter((name) => !all.has(name.replace(/\.sh$/, "-test.sh")))
    .sort(byCodeUnit);
  if (untested.length === 0) return null;
  const scripts = untested.map((s) => `- \`scripts/${s}\``).join("\n");
  return {
    check: "untested-scripts",
    title: `[Patrol] ${untested.length} script(s) without test suites`,
    body: `Scripts missing \`*-test.sh\` suites:\n${scripts}`,
    labels,
    about: untested.join(" "),
    provenFrom: 0,
  };
}

/** Detects recent retry-exhausted runs exceeding `threshold` within the last 7 days. */
export function evaluateRetryExhaustion(
  events: readonly DaemonEvent[],
  threshold: number,
  nowEpochSec: number,
  labels: readonly string[],
): PatrolFinding | null {
  const cutoff = nowEpochSec - 7 * 86400;
  const exhausted = events.filter((e) => {
    // The older log had an event of its own for it.
    const gaveUp = e.type === "daemon.reap" && e.decision === "escalate";
    return (gaveUp || e.type === "daemon.retry_exhausted") && epochOf(e) >= cutoff;
  });
  if (exhausted.length < threshold) return null;
  const times = exhausted.map(epochOf).toSorted((a, b) => b - a);
  const issues = [...new Set(exhausted.map((e) => `#${e.issue ?? "?"}`))].join(", ");
  return {
    check: "retry-exhaustion",
    title: `[Patrol] ${exhausted.length} pipeline(s) exhausted retries in last 7 days`,
    body: `Issues hitting max retries (${exhausted.length} >= threshold ${threshold}): ${issues}.`,
    labels,
    about: "retries used up",
    provenFrom: times[Math.max(threshold, 1) - 1] ?? 0,
  };
}
