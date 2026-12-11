import {
  type Durability,
  type FenceToken,
  idempotencyKey,
} from "../../../shared/kernel/durability";
import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import {
  buildMergeFeedbackComment,
  countStaleApprovals,
  evaluateCheckRunsForHead,
  hasFailingRollup,
  type PrInfo,
} from "../domain/pr-lifecycle";
import type { PrLifecyclePorts } from "../pr-ports";

export interface PrOutputIO {
  out(text: string): void;
  err(text: string): void;
}

const PR_STREAM = "integrations:pr-lifecycle";

export async function withPrLease<T>(
  durability: Durability,
  nowMs: number,
  fn: (fence: FenceToken) => Promise<Result<T, AdapterError>>,
): Promise<Result<T, AdapterError>> {
  const enq = await durability.queue.enqueue({
    pool: PR_STREAM,
    runId: PR_STREAM,
    dedupeKey: `${PR_STREAM}:${nowMs}:${Math.random().toString(36).slice(2)}`,
    payload: {},
  });
  if (!enq.ok && enq.error.kind !== "duplicate") {
    return err({ kind: "failed", message: enq.error.message });
  }
  const claimed = await durability.queue.claim(PR_STREAM, "pr-lifecycle", 30_000);
  if (!claimed.ok) return err({ kind: "failed", message: claimed.error.message });
  if (!claimed.value) return err({ kind: "transient", message: "could not claim pr lease" });
  let outcome: "succeeded" | "failed" = "failed";
  try {
    const res = await fn(claimed.value.fence);
    outcome = res.ok ? "succeeded" : "failed";
    return res;
  } finally {
    await durability.queue.complete(claimed.value.fence, outcome);
  }
}

export async function emitPrEvent(
  ports: PrLifecyclePorts,
  type: string,
  fields: Readonly<Record<string, string | number>>,
): Promise<void> {
  const ms = ports.now();
  const iso = new Date(ms).toISOString();
  const epoch = Math.floor(ms / 1000);
  await withPrLease(ports.durability, ms, async (fence) => {
    const w = await ports.durability.journal.append(fence, {
      type,
      at: iso,
      data: { ...fields, ts_epoch: epoch },
    });
    return w.ok ? ok(undefined) : err({ kind: "failed", message: w.error.message });
  });
  ports.appendEventLine(`${JSON.stringify({ ts: iso, ts_epoch: epoch, type, ...fields })}\n`);
}

export async function validateHeadEvidence(
  prNumber: number,
  info: PrInfo,
  ports: PrLifecyclePorts,
  io: PrOutputIO,
): Promise<boolean> {
  if (!info.headRefOid) {
    io.out("⚠ Could not determine head SHA — falling back to legacy check");
    return true;
  }
  const shortSha = info.headRefOid.slice(0, 7);
  io.out(`▸ Validating evidence for current head SHA: ${shortSha}`);
  const repoRes = await ports.reader.getRepoNameWithOwner();
  if (repoRes.ok && repoRes.value) {
    const runsRes = await ports.reader.getCommitCheckRuns(repoRes.value, info.headRefOid);
    const evalRes = evaluateCheckRunsForHead(runsRes.ok ? runsRes.value : []);
    if (evalRes.verdict === "failed" || evalRes.verdict === "pending") {
      io.err(`✗ PR #${prNumber} blocked — checks not passing for current head ${shortSha}`);
      await emitPrEvent(ports, "pr.merge_failed", {
        pr: prNumber,
        reason: "stale_checks",
        head_sha: shortSha,
      });
      return false;
    }
  }
  const stale = countStaleApprovals(info.reviews, info.latestCommitDate);
  if (stale > 0)
    io.out(`⚠ PR #${prNumber} has ${stale} stale approval(s) from before head ${shortSha}`);
  return true;
}

export async function checkMergeBlockers(
  prNumber: number,
  info: PrInfo,
  ports: PrLifecyclePorts,
  io: PrOutputIO,
): Promise<boolean> {
  if (/conflicting/i.test(info.mergeStateStatus)) {
    io.err(`✗ PR #${prNumber} has merge conflicts — manual intervention required`);
    await emitPrEvent(ports, "pr.merge_failed", { pr: prNumber, reason: "merge_conflicts" });
    return false;
  }
  if (hasFailingRollup(info.statusCheckRollup)) {
    io.err(`✗ PR #${prNumber} has failing CI checks`);
    await emitPrEvent(ports, "pr.merge_failed", { pr: prNumber, reason: "ci_failure" });
    return false;
  }
  if (info.reviews.some((r) => r.state === "CHANGES_REQUESTED")) {
    io.err(`✗ PR #${prNumber} has requested changes`);
    await emitPrEvent(ports, "pr.merge_failed", { pr: prNumber, reason: "changes_requested" });
    return false;
  }
  return true;
}

export async function postIssueFeedback(
  issueNumber: number,
  prNumber: number,
  ports: PrLifecyclePorts,
  io: PrOutputIO,
): Promise<void> {
  io.out(`▸ Posting merge feedback to issue #${issueNumber}...`);
  const res = await withPrLease(ports.durability, ports.now(), (fence) =>
    ports.writer.commentOnIssue(
      fence,
      idempotencyKey("issue-merge-feedback", String(issueNumber), String(prNumber)),
      issueNumber,
      buildMergeFeedbackComment(prNumber),
    ),
  );
  if (res.ok) {
    io.out(`✓ Posted feedback to issue #${issueNumber}`);
    await emitPrEvent(ports, "issue.pr_merged_feedback", { issue: issueNumber, pr: prNumber });
  } else {
    io.out(`⚠ Failed to post feedback to issue #${issueNumber}`);
  }
}
