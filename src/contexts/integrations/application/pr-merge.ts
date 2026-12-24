/** `shipwright pr merge`: merges what the pipeline's own merge rule allows, and nothing else (F2). */
import {
  buildMergeFeedbackComment,
  checksVerdict,
  extractOriginatingIssue,
  type PrInfo,
  renderPrHelp,
} from "../domain/pr-lifecycle";
import { runsNamedOn, verdictOn } from "../domain/pr-merge-verdict";
import type { PrIO, PrLifecyclePort } from "../pr-ports";

interface Refusal {
  readonly reason: string;
  readonly say: string;
  readonly details?: readonly string[];
}

/** What GitHub says against merging the pull request as it is now, or null. */
function githubRefusal(pr: PrInfo): Refusal | null {
  if (/dirty|conflicting/i.test(pr.mergeStateStatus))
    return { reason: "merge_conflicts", say: "has merge conflicts" };
  const checks = checksVerdict(pr.statusCheckRollup);
  if (checks !== "SUCCESS") return { reason: "ci_failure", say: `is not green: ${checks}` };
  return pr.reviews.some((r) => r.state === "CHANGES_REQUESTED")
    ? { reason: "changes_requested", say: "has requested changes" }
    : null;
}

/** What the pipeline's proved rule said against merging this commit, or null when it said yes. */
async function ruleRefusal(pr: PrInfo, port: PrLifecyclePort): Promise<Refusal | null> {
  const journals = await Promise.all(runsNamedOn(pr).map((run) => port.readRunJournal(run)));
  const verdict = verdictOn(pr, journals.flat());
  if (verdict?.allowed) return null;
  if (verdict)
    return {
      reason: "merge_rule",
      say: "waits for a person: the pipeline's merge rule said no",
      details: verdict.reasons,
    };
  const commit = pr.headRefOid.slice(0, 7) || "unknown";
  return {
    reason: "no_verdict",
    say: `waits for a person: no pipeline run on this machine judged commit ${commit}`,
  };
}

async function refuse(pr: PrInfo, no: Refusal, port: PrLifecyclePort, io: PrIO): Promise<number> {
  io.err(`✗ PR #${pr.number} ${no.say}`);
  for (const detail of no.details ?? []) io.err(`  - ${detail}`);
  await port.emitEvent("pr.merge_failed", { pr: String(pr.number), reason: no.reason });
  return 1;
}

async function postMergeIssueFeedback(pr: PrInfo, port: PrLifecyclePort, io: PrIO): Promise<void> {
  const issue = extractOriginatingIssue(pr.body);
  if (!issue) return;
  const issueNum = Number.parseInt(issue, 10);
  if (!Number.isInteger(issueNum) || issueNum <= 0) return;
  io.out(`▸ Posting merge feedback to issue #${issueNum}...`);
  const fb = await port.commentOnIssue(issueNum, buildMergeFeedbackComment(pr.number));
  if (!fb.ok) {
    io.err(`⚠ Failed to post feedback to issue #${issueNum}`);
    return;
  }
  io.out(`✓ Posted feedback to issue #${issueNum}`);
  await port.emitEvent("issue.pr_merged_feedback", {
    issue: String(issueNum),
    pr: String(pr.number),
  });
}

/** The open pull request, or null after saying why there is none to merge. */
async function openPr(prNumber: string, port: PrLifecyclePort, io: PrIO): Promise<PrInfo | null> {
  if (!port.readConfig().autoMergeEnabled) {
    io.err("⚠ Auto-merge is disabled in configuration");
    return null;
  }
  const info = await port.getPrInfo(prNumber);
  if (!info.ok) {
    io.err(`✗ Failed to fetch PR #${prNumber}: ${info.error.message}`);
    return null;
  }
  if (info.value.state === "OPEN") return info.value;
  io.err(`⚠ PR #${prNumber} is not open (state: ${info.value.state})`);
  return null;
}

export async function mergePr(prNumber: string, port: PrLifecyclePort, io: PrIO): Promise<number> {
  if (!prNumber) {
    io.err("✗ PR number required");
    io.out(renderPrHelp());
    return 1;
  }
  io.out(`▸ Attempting auto-merge of PR #${prNumber}...`);
  const pr = await openPr(prNumber, port, io);
  if (!pr) return 1;
  const no = githubRefusal(pr) ?? (await ruleRefusal(pr, port));
  if (no) return refuse(pr, no, port, io);
  const shortSha = pr.headRefOid.slice(0, 7);
  io.out(`▸ Merging PR #${prNumber} with squash (head: ${shortSha})...`);
  const merged = await port.mergePrSquash(pr.number, pr.headRefOid);
  if (!merged.ok) {
    io.err(`✗ Failed to merge PR #${prNumber}: ${merged.error.message}`);
    await port.emitEvent("pr.merge_failed", { pr: prNumber, reason: "merge_command_failed" });
    return 1;
  }
  io.out(`✓ PR #${prNumber} merged and branch deleted`);
  await port.emitEvent("pr.merged", { pr: prNumber, head_sha: shortSha });
  await postMergeIssueFeedback(pr, port, io);
  return 0;
}
