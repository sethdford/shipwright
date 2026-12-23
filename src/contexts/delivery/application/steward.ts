/**
 * PR steward use cases (ADR-0017). `inspectPull` reads a PR and decides the next action; the
 * caller (the bash pipeline stage) runs a fix round through the patch handoff, then calls
 * `pushFix` (steward-push.ts), `postReplies` and `rerunJobs`, each an idempotent GitHub write.
 */
import { type FenceToken, idempotencyKey } from "../../../shared/kernel/durability";
import type { AdapterError } from "../../../shared/kernel/ports";
import { ok, type Result } from "../../../shared/kernel/result";
import {
  type FixBrief,
  type FixerReply,
  fixBrief,
  parseReplies,
  replyBody,
  summaryBody,
} from "../domain/steward-brief";
import {
  type BaseFailures,
  type CheckFailure,
  type CheckRun,
  type ChecksSummary,
  checkKey,
  checkState,
  failureSignatures,
  latestRuns,
  summarizeChecks,
  triageFailures,
} from "../domain/steward-ci";
import {
  decideNext,
  type StewardDecision,
  type StewardHistory,
  type StewardLimits,
} from "../domain/steward-policy";
import {
  type ActionableComment,
  actionableComments,
  candidateWriters,
} from "../domain/steward-reviews";
import type { StewardPorts, StewardReader } from "../ports";
import { withStewardFence } from "./steward-lease";

export interface InspectRequest {
  readonly pr: number;
  readonly history: StewardHistory;
  readonly limits: StewardLimits;
  readonly bots: ReadonlySet<string>;
  /** The caller waited long enough that a commit with no checks has no CI. */
  readonly noChecksOk?: boolean;
  /** The caller can merge the base into the branch and resolve a conflict. */
  readonly canMergeBase?: boolean;
}

export interface StewardReport {
  readonly pr: number;
  readonly state: "open" | "closed" | "merged";
  readonly headSha: string;
  readonly baseSha: string;
  readonly headRef: string;
  readonly checks: ChecksSummary;
  readonly failures: readonly CheckFailure[];
  readonly comments: readonly ActionableComment[];
  readonly decision: StewardDecision;
  /** Present when the decision is fix. */
  readonly brief: FixBrief | null;
}

/** At most this many failed jobs' logs are read per round. */
const MAX_LOGS = 8;

export async function inspectPull(
  ports: StewardPorts,
  req: InspectRequest,
): Promise<Result<StewardReport, AdapterError>> {
  const self = await ports.reader.self();
  if (!self.ok) return self;
  const pull = await ports.reader.pull(req.pr);
  if (!pull.ok) return pull;
  const { state, headSha, baseSha, headRef, conflicts } = pull.value;
  const runs = await ports.reader.checkRuns(headSha);
  if (!runs.ok) return runs;
  const failures = await classify(ports.reader, latestRuns(runs.value), baseSha);
  const comments = await trustedComments(ports.reader, req, self.value);
  if (!comments.ok) return comments;
  const checks = summarizeChecks(runs.value);
  const decision = decideNext(
    {
      prState: state,
      fork: pull.value.crossRepository,
      conflicts: conflicts === true,
      canMergeBase: req.canMergeBase === true,
      noChecksOk: req.noChecksOk === true,
      checks,
      failures,
      comments: comments.value,
    },
    req.history,
    req.limits,
  );
  return ok({
    pr: req.pr,
    ...{ state, headSha, baseSha, headRef },
    checks,
    failures,
    comments: comments.value,
    decision,
    brief: decision.action === "fix" ? fixBrief(decision) : null,
  });
}

const WRITE = new Set(["admin", "maintain", "write"]);

/** Actionable comments, with each human author's repository permission looked up (write or more). */
async function trustedComments(
  reader: StewardReader,
  req: InspectRequest,
  self: string,
): Promise<Result<ActionableComment[], AdapterError>> {
  const raw = await reader.comments(req.pr);
  if (!raw.ok) return raw;
  const writers = new Set<string>();
  for (const login of candidateWriters(raw.value)) {
    const p = await reader.permission(login);
    if (!p.ok) return p;
    if (WRITE.has(p.value)) writers.add(login);
  }
  return ok(actionableComments(raw.value, { self, bots: req.bots, handled: new Set(), writers }));
}

/** Failed checks with their logs, and which of them also fail on the base commit. */
async function classify(
  reader: StewardReader,
  runs: readonly CheckRun[],
  baseSha: string,
): Promise<CheckFailure[]> {
  const failed = runs.filter((r) => checkState(r) === "failed");
  if (failed.length === 0) return [];
  const withLogs = await Promise.all(
    failed.map(async (run, i) => {
      if (run.jobId === null || i >= MAX_LOGS) return { run, log: "" };
      const log = await reader.jobLog(run.jobId);
      return log.ok ? { run, log: log.value } : { run, log: "", unread: log.error.message };
    }),
  );
  const headKeys = new Set(failed.map((r) => checkKey(r)));
  return triageFailures(withLogs, await failingOn(reader, baseSha, headKeys));
}

/** Failure signatures per `(app, check name)` on `sha`. Unknown (unreadable) means none excused. */
async function failingOn(
  reader: StewardReader,
  sha: string,
  headKeys: ReadonlySet<string>,
): Promise<BaseFailures> {
  if (!/^[0-9a-f]{40}$/.test(sha)) return new Map();
  const runs = await reader.checkRuns(sha);
  if (!runs.ok) return new Map();
  const baseFailed = latestRuns(runs.value).filter(
    (r) => checkState(r) === "failed" && headKeys.has(checkKey(r)),
  );
  const entries = await Promise.all(
    baseFailed.slice(0, MAX_LOGS).map(async (run) => {
      if (run.jobId === null) return [checkKey(run), new Set<string>()] as const;
      const log = await reader.jobLog(run.jobId);
      return [checkKey(run), log.ok ? failureSignatures(log.value) : new Set<string>()] as const;
    }),
  );
  return new Map(entries);
}

export interface ReplyRequest {
  readonly pr: number;
  readonly sha: string;
  /** The comments the fix round was given (from its report). */
  readonly offered: readonly ActionableComment[];
  /** The fixer's report file contents ("" when it wrote none). */
  readonly repliesText: string;
  /** False when the round committed nothing: a "fixed" report is then posted as no change. */
  readonly changed: boolean;
  /** Live lease fence when the caller already holds one; else a scoped PR lease is acquired. */
  readonly fence?: FenceToken;
}

export interface ReplyOutcome {
  readonly replied: readonly number[];
  /** Offered comments the fixer did not report on: offered again next round, up to the limit. */
  readonly unhandled: readonly number[];
}

export async function postReplies(
  ports: StewardPorts,
  req: ReplyRequest,
): Promise<Result<ReplyOutcome, AdapterError>> {
  const replies = parseReplies(req.repliesText, new Set(req.offered.map((c) => c.id))).map((r) =>
    !req.changed && r.status === "fixed" ? { ...r, status: "declined" as const } : r,
  );
  if (replies.length === 0) return ok({ replied: [], unhandled: req.offered.map((c) => c.id) });
  return withStewardFence(ports.queue, req.pr, `reply:${req.sha}`, req.fence, (fence) =>
    writeReplies(ports, req, replies, fence),
  );
}

async function writeReplies(
  ports: StewardPorts,
  req: ReplyRequest,
  replies: readonly FixerReply[],
  fence: FenceToken,
): Promise<Result<ReplyOutcome, AdapterError>> {
  const byId = new Map(req.offered.map((c) => [c.id, c]));
  const inline = replies.filter((r) => byId.get(r.id)?.kind === "inline");
  const rest = replies.filter((r) => byId.get(r.id)?.kind !== "inline");
  for (const r of inline) {
    const c = byId.get(r.id) as ActionableComment;
    const key = idempotencyKey("steward", `pr${req.pr}`, "reply", String(r.id), req.sha);
    const posted = await ports.writer.replyToReviewComment(
      fence,
      key,
      req.pr,
      c.threadId,
      replyBody([r.id], r.status, r.note, req.sha),
    );
    if (!posted.ok) return posted;
  }
  const summary = await postSummary(ports, req, rest, fence);
  if (!summary.ok) return summary;
  const replied = new Set(replies.map((r) => r.id));
  return ok({
    replied: [...replied],
    unhandled: req.offered.map((c) => c.id).filter((id) => !replied.has(id)),
  });
}

async function postSummary(
  ports: StewardPorts,
  req: ReplyRequest,
  replies: readonly FixerReply[],
  fence: FenceToken,
): Promise<Result<void, AdapterError>> {
  if (replies.length === 0) return ok(undefined);
  const ids = replies.map((r) => String(r.id)).join("-");
  const key = idempotencyKey("steward", `pr${req.pr}`, "summary", ids, req.sha);
  const posted = await ports.writer.commentOnPull(
    fence,
    key,
    req.pr,
    summaryBody(replies, req.sha),
  );
  return posted.ok ? ok(undefined) : posted;
}

export async function rerunJobs(
  ports: StewardPorts,
  pr: number,
  jobIds: readonly number[],
  fence?: FenceToken,
): Promise<Result<readonly number[], AdapterError>> {
  if (jobIds.length === 0) return ok([]);
  return withStewardFence(ports.queue, pr, `rerun:${jobIds.join(",")}`, fence, async (live) => {
    const done: number[] = [];
    for (const id of jobIds) {
      const r = await ports.writer.rerunJob(
        live,
        idempotencyKey("steward", `pr${pr}`, "rerun", String(id)),
        id,
      );
      if (!r.ok) return r;
      done.push(id);
    }
    return ok(done);
  });
}
