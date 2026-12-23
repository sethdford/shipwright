/** Application use case for `shipwright pr`. Pure F2 — depends only on PrLifecyclePort. */
import { lastWorkedOnMs, openedByShipwright } from "../domain/pr-activity";
import {
  analyzePrDiff,
  buildMergeFeedbackComment,
  buildReviewCommentBody,
  buildStaleCloseComment,
  computePrRiskTier,
  countStaleApprovals,
  evaluateHeadChecks,
  extractOriginatingIssue,
  type PrCommand,
  type PrInfo,
  renderPrHelp,
  renderPrStatusTable,
} from "../domain/pr-lifecycle";
import type { PrLifecyclePort } from "../pr-ports";

export interface PrIO {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

/** The open pull requests, or null after saying that GitHub did not answer. */
async function openPrs(port: PrLifecyclePort, io: PrIO): Promise<readonly PrInfo[] | null> {
  const res = await port.listOpenAuthoredPrs();
  if (res.ok) return res.value;
  io.err(`✗ GitHub did not list the pull requests: ${res.error.message}`);
  return null;
}

async function handleReview(prNumber: string, port: PrLifecyclePort, io: PrIO): Promise<number> {
  if (!prNumber) {
    io.err("✗ PR number required");
    io.out(renderPrHelp());
    return 1;
  }
  io.out(`▸ Running review pass on PR #${prNumber}...`);
  const infoRes = await port.getPrInfo(prNumber);
  if (!infoRes.ok) {
    io.err(`✗ Failed to fetch PR #${prNumber}: ${infoRes.error.message}`);
    return 1;
  }
  const pr = infoRes.value;
  io.out(`▸ PR: ${pr.title} (branch: ${pr.headRefName})`);
  const diffRes = await port.getPrDiff(prNumber);
  if (!diffRes.ok) {
    io.err(`✗ Failed to get PR diff: ${diffRes.error.message}`);
    return 1;
  }
  if (!diffRes.value.trim()) {
    io.err(`⚠ No diff found for PR #${prNumber}`);
    return 1;
  }
  const analysis = analyzePrDiff(diffRes.value);
  io.out(
    `▸ Diff analysis: ${analysis.fileCount} files, +${analysis.lineAdditions}/-${analysis.lineDeletions} lines`,
  );
  const commented = await port.commentOnPr(pr.number, buildReviewCommentBody(analysis));
  if (!commented.ok) io.err("⚠ Failed to post review comment");
  io.out(`✓ Review complete for PR #${prNumber} (${analysis.warnings.length} issues found)`);
  await port.emitEvent("pr.review_complete", {
    pr: prNumber,
    issues_found: analysis.warnings.length,
  });
  return 0;
}

async function checkHeadDiscipline(pr: PrInfo, port: PrLifecyclePort, io: PrIO): Promise<boolean> {
  if (!pr.headRefOid) {
    io.err("⚠ Could not determine head SHA — falling back to legacy check");
    return true;
  }
  const shortSha = pr.headRefOid.slice(0, 7);
  io.out(`▸ Validating evidence for current head SHA: ${shortSha}`);
  const runs = await port.getCommitCheckRuns(pr.headRefOid);
  if (runs === null) {
    io.err("⚠ Could not detect repo — skipping SHA discipline check");
  } else if (runs.length === 0) {
    io.err(`⚠ No check runs found for head SHA ${shortSha}`);
  } else {
    const check = evaluateHeadChecks(runs);
    if (!check.ok) {
      io.err(`✗ PR #${pr.number} blocked — checks not passing for current head ${shortSha}`);
      await port.emitEvent("pr.merge_failed", {
        pr: String(pr.number),
        reason: "stale_checks",
        head_sha: shortSha,
      });
      return false;
    }
    io.out(`▸ All ${check.total} checks passed for current head SHA ${shortSha}`);
  }
  const latestDate = pr.commits.at(-1)?.committedDate ?? "";
  const stale = countStaleApprovals(pr.reviews, latestDate);
  if (stale > 0) {
    io.err(`⚠ PR #${pr.number} has ${stale} stale approval(s) from before head ${shortSha}`);
  }
  return true;
}

async function checkMergeGates(pr: PrInfo, port: PrLifecyclePort, io: PrIO): Promise<boolean> {
  if (pr.mergeStateStatus.toLowerCase().includes("conflicting")) {
    io.err(`✗ PR #${pr.number} has merge conflicts — manual intervention required`);
    await port.emitEvent("pr.merge_failed", { pr: String(pr.number), reason: "merge_conflicts" });
    return false;
  }
  const states = pr.statusCheckRollup.map((s) => (s.state ?? "").toLowerCase()).filter(Boolean);
  if (states.length === 0 || states.some((s) => s.includes("failure") || s.includes("error"))) {
    io.err(`✗ PR #${pr.number} has failing CI checks`);
    await port.emitEvent("pr.merge_failed", { pr: String(pr.number), reason: "ci_failure" });
    return false;
  }
  if (pr.reviews.some((r) => r.state === "CHANGES_REQUESTED")) {
    io.err(`✗ PR #${pr.number} has requested changes`);
    await port.emitEvent("pr.merge_failed", { pr: String(pr.number), reason: "changes_requested" });
    return false;
  }
  return true;
}

async function postMergeIssueFeedback(pr: PrInfo, port: PrLifecyclePort, io: PrIO): Promise<void> {
  const issue = extractOriginatingIssue(pr.body);
  if (!issue) return;
  const issueNum = Number.parseInt(issue, 10);
  if (!Number.isInteger(issueNum) || issueNum <= 0) return;
  io.out(`▸ Posting merge feedback to issue #${issueNum}...`);
  const fb = await port.commentOnIssue(issueNum, buildMergeFeedbackComment(pr.number));
  if (fb.ok) {
    io.out(`✓ Posted feedback to issue #${issueNum}`);
    await port.emitEvent("issue.pr_merged_feedback", {
      issue: String(issueNum),
      pr: String(pr.number),
    });
  } else {
    io.err(`⚠ Failed to post feedback to issue #${issueNum}`);
  }
}

async function handleMerge(prNumber: string, port: PrLifecyclePort, io: PrIO): Promise<number> {
  if (!prNumber) {
    io.err("✗ PR number required");
    io.out(renderPrHelp());
    return 1;
  }
  io.out(`▸ Attempting auto-merge of PR #${prNumber}...`);
  if (!port.readConfig().autoMergeEnabled) {
    io.err("⚠ Auto-merge is disabled in configuration");
    return 1;
  }
  const infoRes = await port.getPrInfo(prNumber);
  if (!infoRes.ok) {
    io.err(`✗ Failed to fetch PR #${prNumber}: ${infoRes.error.message}`);
    return 1;
  }
  const pr = infoRes.value;
  if (pr.state !== "OPEN") {
    io.err(`⚠ PR #${prNumber} is not open (state: ${pr.state})`);
    return 1;
  }
  if (!(await checkHeadDiscipline(pr, port, io))) return 1;
  const files = await port.getPrChangedFiles(prNumber);
  const riskTier = computePrRiskTier(files, port.readRiskTierRules());
  io.out(`▸ Risk tier: ${riskTier}`);
  if (!(await checkMergeGates(pr, port, io))) return 1;
  const shortSha = pr.headRefOid.slice(0, 7);
  io.out(`▸ Merging PR #${prNumber} with squash (tier: ${riskTier}, head: ${shortSha})...`);
  const merged = await port.mergePrSquash(pr.number);
  if (!merged.ok) {
    io.err(`✗ Failed to merge PR #${prNumber}`);
    await port.emitEvent("pr.merge_failed", { pr: prNumber, reason: "merge_command_failed" });
    return 1;
  }
  io.out(`✓ PR #${prNumber} merged and branch deleted`);
  await port.emitEvent("pr.merged", { pr: prNumber, risk_tier: riskTier, head_sha: shortSha });
  await postMergeIssueFeedback(pr, port, io);
  return 0;
}

async function handleCleanup(port: PrLifecyclePort, io: PrIO): Promise<number> {
  io.out("▸ Cleaning up stale pull requests...");
  const staleMs = port.readConfig().staleDays * 86_400_000;
  const now = port.nowMs();
  const prs = await openPrs(port, io);
  if (prs === null) return 1;
  let closedCount = 0;
  for (const pr of prs) {
    if (now - Date.parse(pr.createdAt) <= staleMs) continue;
    const details = await port.getPrInfo(String(pr.number));
    if (!details.ok) {
      io.err(`✗ Left PR #${pr.number} open: ${details.error.message}`);
      continue;
    }
    const idleMs = now - lastWorkedOnMs(details.value);
    const idleTooLong = Number.isFinite(idleMs) && idleMs > staleMs;
    if (!openedByShipwright(details.value) || !idleTooLong) continue;
    const ageDays = Math.floor(idleMs / 86_400_000);
    io.out(`▸ Closing stale PR #${pr.number}: ${pr.title} (no work for ${ageDays} days)`);
    await port.commentOnPr(pr.number, buildStaleCloseComment(pr.number, ageDays));
    const closed = await port.closePr(pr.number);
    if (closed.ok) {
      io.out(`✓ Closed PR #${pr.number}`);
      closedCount++;
      await port.emitEvent("pr.closed_stale", { pr: String(pr.number), age_days: ageDays });
    }
  }
  if (closedCount === 0) io.out("▸ No stale PRs found");
  else io.out(`✓ Cleaned up ${closedCount} stale PR(s)`);
  return 0;
}

async function handleStatus(port: PrLifecyclePort, io: PrIO): Promise<number> {
  io.out("▸ Shipwright Pull Requests Status");
  io.out("");
  const prs = await openPrs(port, io);
  if (prs === null) return 1;
  io.out(renderPrStatusTable(prs, port.nowMs()));
  return 0;
}

async function handlePatrol(port: PrLifecyclePort, io: PrIO): Promise<number> {
  io.out("▸ Running PR lifecycle patrol...");
  io.out("▸ Phase 1: Reviewing open PRs...");
  const open = await openPrs(port, io);
  if (open === null) return 1;
  for (const pr of open) {
    await handleReview(String(pr.number), port, io);
  }
  io.out("▸ Phase 2: Attempting auto-merges...");
  for (const pr of open) {
    await handleMerge(String(pr.number), port, io);
  }
  io.out("▸ Phase 3: Cleaning up stale PRs...");
  if ((await handleCleanup(port, io)) !== 0) return 1;
  io.out("✓ PR lifecycle patrol complete");
  await port.emitEvent("pr_patrol.complete", {});
  return 0;
}

export async function runPrLifecycle(
  cmd: PrCommand,
  port: PrLifecyclePort,
  io: PrIO,
): Promise<number> {
  switch (cmd.kind) {
    case "help":
      io.out(renderPrHelp());
      return 0;
    case "review":
      return handleReview(cmd.prNumber, port, io);
    case "merge":
      return handleMerge(cmd.prNumber, port, io);
    case "cleanup":
      return handleCleanup(port, io);
    case "status":
      return handleStatus(port, io);
    case "patrol":
      return handlePatrol(port, io);
    case "unknown":
      io.err(`✗ Unknown command: ${cmd.subcommand}`);
      io.out(renderPrHelp());
      return 1;
  }
}
