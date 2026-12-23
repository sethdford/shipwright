import {
  attemptAllowed,
  autoMergeAllowed,
  countsAfterRepair,
  retryAllowed,
  stageSettled,
} from "../../src/shared/kernel/verified-core";
import type { JournalEntry } from "./evidence";

/**
 * The proofs are about the rules, not about the callers. So a bake asks the proved rules again, with
 * what Shipwright wrote down and with what GitHub's side shows, and reports each decision that comes
 * out differently.
 */

/** The daemon's cap on retries (`DEFAULT_FLOW_POLICY.fixLoopCap`), written down a second time. */
const RETRY_CAP = 3;
/** The stages that judge the code: a repair makes what they said before worthless. */
const CHECKS = ["test", "review", "compound_quality", "audit"];

export interface StageOrder {
  readonly id: string;
  readonly enabled: boolean;
}

type Ends = ReadonlyMap<string, "complete" | "skipped">;

const settled = (ends: Ends, { id, enabled }: StageOrder): boolean =>
  stageSettled(enabled, ends.get(id) === "complete", ends.get(id) === "skipped");

/** What still counts after a repair, which goes back to the build. */
const afterRepair = (ends: Ends): Ends =>
  new Map(
    [...ends].filter(([id]) => id !== "build" && countsAfterRepair(CHECKS.includes(id), true)),
  );

function replayRun(run: string, entries: readonly JournalEntry[], stages: readonly StageOrder[]) {
  const problems: string[] = [];
  let ends: Ends = new Map();
  for (const { type, data } of entries) {
    if (type === "pipeline.self_heal") ends = afterRepair(ends);
    const end = { "stage.completed": "complete", "stage.skipped": "skipped" }[type];
    if (!end && type !== "stage.failed") continue;
    const at = stages.findIndex((s) => s.id === data.stage);
    const early = stages.slice(0, Math.max(at, 0)).filter((s) => !settled(ends, s));
    if (at < 0) problems.push(`${run} ran the unknown stage ${data.stage}`);
    for (const s of early) problems.push(`${run} ran ${data.stage} although ${s.id} was not done`);
    if (end) ends = new Map([...ends, [String(data.stage), end as "complete" | "skipped"]]);
  }
  return problems;
}

/** No stage of any pipeline ran before the ones above it were settled. */
export function replayStages(
  journal: readonly JournalEntry[],
  stages: readonly StageOrder[],
): readonly string[] {
  const entries = journal.filter((e) => /^(stage\.|pipeline\.self_heal)/.test(e.type));
  const runs = [...new Set(entries.map((e) => e.stream))];
  return runs.flatMap((run) =>
    replayRun(
      run,
      entries.filter((e) => e.stream === run),
      stages,
    ),
  );
}

/** One row of the daemon's queue, oldest first: attempt 0 is the first start. */
export interface QueuedStart {
  readonly issue: number;
  readonly attempt: number;
  readonly outcome: string | null;
  /** How often a daemon claimed it. */
  readonly claims: number;
}

/** Every retry followed a failure and was allowed, and every start had a claim of its own. */
export function replayStarts(
  queue: readonly QueuedStart[],
  journal: readonly JournalEntry[],
  maxRetries: number,
): readonly string[] {
  const wrongRetries = queue.flatMap(({ issue, attempt }, i) => {
    // The start right before it: an issue that a person let start over has a first start twice.
    const before = queue.slice(0, i).findLast((q) => q.issue === issue);
    const allowed =
      attemptAllowed(attempt, RETRY_CAP) &&
      (attempt === 0 ||
        (before?.attempt === attempt - 1 &&
          before.outcome === "failed" &&
          retryAllowed(attempt - 1, maxRetries, RETRY_CAP)));
    return allowed ? [] : [`retry ${attempt} of issue #${issue} was not allowed`];
  });
  const issues = [...new Set(queue.map((q) => q.issue))];
  const unclaimed = issues.flatMap((issue) => {
    const claims = queue.filter((q) => q.issue === issue).reduce((n, q) => n + q.claims, 0);
    const starts = journal.filter(
      (e) => e.stream === `issue-${issue}` && e.type === "daemon.spawn",
    ).length;
    return starts > claims
      ? [`issue #${issue} was started ${starts} times on ${claims} claims`]
      : [];
  });
  return [...wrongRetries, ...unclaimed];
}

/** A merged pull request, measured in GitHub's own copy of the repository. */
export interface MergedPull {
  readonly number: number;
  readonly headSha: string;
  readonly files: number;
  readonly lines: number;
}

const FLAGS = [
  ...["redteamFailed", "hasReceipt", "testsPassed", "auditPassed", "appProofFailed"],
  ...["mergeRiskBlocked", "reviewApproved", "mutationOk", "unsigned"],
];
type Facts = Readonly<Record<string, number & boolean>>;

const factsOf = (verdict: JournalEntry): Facts | null => {
  const facts = verdict.data.facts as Facts | null;
  const complete =
    facts !== null &&
    ["highRiskFiles", "linesChanged", "filesChanged"].every((k) =>
      Number.isSafeInteger(facts[k]),
    ) &&
    FLAGS.every((k) => typeof facts[k] === "boolean");
  return complete ? facts : null;
};

function ruleSays(f: Facts): boolean {
  const flag = (name: string): boolean => f[name] === true;
  return autoMergeAllowed(
    Number(f.highRiskFiles),
    Number(f.linesChanged),
    Number(f.filesChanged),
    flag("redteamFailed"),
    flag("hasReceipt"),
    flag("testsPassed"),
    flag("auditPassed"),
    flag("appProofFailed"),
    flag("mergeRiskBlocked"),
    flag("reviewApproved"),
    flag("mutationOk"),
    flag("unsigned"),
  );
}

function replayMerge(pull: MergedPull, verdicts: readonly JournalEntry[]): readonly string[] {
  const say = (text: string) => [`pull request #${pull.number} was merged ${text}`];
  const last = verdicts.findLast(
    ({ data }) => data.pr === pull.number && data.headSha === pull.headSha,
  );
  if (last?.data.allowed !== true) return say("without a decision about its last commit");
  const facts = factsOf(last);
  if (!facts) return say("on evidence that is not complete");
  const { filesChanged, linesChanged } = facts;
  if (Number(filesChanged) === pull.files && Number(linesChanged) === pull.lines) return [];
  return say(
    `as ${filesChanged} files and ${linesChanged} lines, but it changes ${pull.files} and ${pull.lines}`,
  );
}

/**
 * Every decision about a merge is the one that the proved rule makes of the same evidence, and what
 * was merged is what was decided about. `merged` leaves out what a person merged.
 */
export function replayMerges(
  journal: readonly JournalEntry[],
  merged: readonly MergedPull[],
): readonly string[] {
  const verdicts = journal.filter((e) => e.type === "pipeline.merge_verdict");
  const wrong = verdicts.flatMap((v) => {
    const facts = factsOf(v);
    const rule = facts !== null && ruleSays(facts);
    return rule === v.data.allowed
      ? []
      : [
          `the merge of pull request #${v.data.pr} was ${v.data.allowed}, but the rule says ${rule}`,
        ];
  });
  return [...wrong, ...merged.flatMap((pull) => replayMerge(pull, verdicts))];
}
