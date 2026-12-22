/** Use case for `shipwright review-rerun` (F2 — depends on ports only). */
import {
  buildRerunCommentBody,
  evaluateReviewChecks,
  hasRerunRequest,
  parseReviewRerunArgs,
  renderReviewRerunHelp,
} from "../domain/review-rerun";
import type { ReviewRerunPort } from "../review-rerun-ports";

export interface ReviewRerunIO {
  out(line: string): void;
  err(line: string): void;
}

async function handleRequest(
  prNumber: string,
  headSha: string,
  reviewAgent: string,
  port: ReviewRerunPort,
  io: ReviewRerunIO,
): Promise<number> {
  if (!prNumber || !headSha) {
    io.err("✗ Usage: shipwright review-rerun request <pr_number> <head_sha> [review_agent]");
    return 1;
  }
  const marker = await port.readPolicyRerunMarker();
  const shortSha = headSha.slice(0, 7);
  const comments = await port.listPrCommentBodies(prNumber);
  if (hasRerunRequest(comments, marker, headSha)) {
    io.out(`▸ Rerun already requested for PR #${prNumber} at SHA ${shortSha} — skipping`);
    return 0;
  }
  const body = buildRerunCommentBody(marker, headSha, reviewAgent);
  const posted = await port.postPrComment(prNumber, headSha, body);
  if (!posted) {
    io.err(`✗ Failed to post rerun comment on PR #${prNumber}`);
    return 1;
  }
  await port.recordRerunEvent(prNumber, shortSha, reviewAgent);
  io.out(`✓ Rerun requested for PR #${prNumber} at SHA ${shortSha}`);
  return 0;
}

async function handleCheck(
  prNumber: string,
  port: ReviewRerunPort,
  io: ReviewRerunIO,
): Promise<number> {
  if (!prNumber) {
    io.err("✗ Usage: shipwright review-rerun check <pr_number>");
    return 1;
  }
  const headSha = await port.getPrHeadSha(prNumber);
  if (!headSha) {
    io.err(`✗ Could not get head SHA for PR #${prNumber}`);
    return 1;
  }
  const marker = await port.readPolicyRerunMarker();
  const comments = await port.listPrCommentBodies(prNumber);
  const shortSha = headSha.slice(0, 7);
  if (hasRerunRequest(comments, marker, headSha)) {
    io.out(`▸ Rerun already requested for current head ${shortSha}`);
  } else {
    io.out(`▸ No rerun requested for current head ${shortSha}`);
  }
  io.out(`head_sha=${headSha}`);
  return 0;
}

async function handleWait(
  headSha: string,
  timeoutArg: number,
  port: ReviewRerunPort,
  io: ReviewRerunIO,
): Promise<number> {
  if (!headSha) {
    io.err("✗ Usage: shipwright review-rerun wait <pr_number> <head_sha> [timeout_minutes]");
    return 1;
  }
  const timeoutMinutes = await port.readPolicyTimeoutMinutes(timeoutArg);
  const shortSha = headSha.slice(0, 7);
  const deadline = port.nowEpochSec() + timeoutMinutes * 60;
  io.out(`▸ Waiting for review completion on ${shortSha} (timeout: ${timeoutMinutes}m)...`);
  while (port.nowEpochSec() < deadline) {
    const ownerRepo = await port.getRepoNameWithOwner();
    if (!ownerRepo) {
      io.out("⚠ Cannot detect repo");
      return 1;
    }
    const verdict = evaluateReviewChecks(await port.listReviewCheckRuns(ownerRepo, headSha));
    if (verdict === "failed") {
      io.err(`✗ Review check failed for SHA ${shortSha}`);
      return 1;
    }
    if (verdict === "passed") {
      io.out(`✓ Review check passed for SHA ${shortSha}`);
      return 0;
    }
    await port.sleepMs(30_000);
  }
  io.err(`✗ Review timed out after ${timeoutMinutes}m for SHA ${shortSha}`);
  return 1;
}

export async function runReviewRerun(
  args: readonly string[],
  port: ReviewRerunPort,
  io: ReviewRerunIO,
): Promise<number> {
  const action = parseReviewRerunArgs(args);
  if (action.kind === "help") {
    io.out(renderReviewRerunHelp());
    return 0;
  }
  if (action.kind === "unknown") {
    io.err(`✗ Unknown subcommand: ${action.subcommand}`);
    io.out(renderReviewRerunHelp());
    return 1;
  }
  if (action.kind === "request") {
    return handleRequest(action.prNumber, action.headSha, action.reviewAgent, port, io);
  }
  if (action.kind === "check") {
    return handleCheck(action.prNumber, port, io);
  }
  return handleWait(action.headSha, action.timeoutMinutes, port, io);
}
