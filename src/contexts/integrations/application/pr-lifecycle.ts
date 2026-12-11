import { idempotencyKey } from "../../../shared/kernel/durability";
import {
  analyzePrDiff,
  buildReviewComment,
  buildStaleCloseComment,
  computeRiskTier,
  extractOriginatingIssue,
  isShipwrightPrTitle,
  parsePrArgs,
  renderPrHelp,
  renderPrStatus,
} from "../domain/pr-lifecycle";
import type { PrLifecyclePorts } from "../pr-ports";
import {
  checkMergeBlockers,
  emitPrEvent,
  type PrOutputIO,
  postIssueFeedback,
  validateHeadEvidence,
  withPrLease,
} from "./pr-lifecycle-helpers";

export type { PrOutputIO };

async function runReview(
  prNumber: number,
  ports: PrLifecyclePorts,
  io: PrOutputIO,
): Promise<number> {
  io.out(`▸ Running review pass on PR #${prNumber}...`);
  const infoRes = await ports.reader.getPrInfo(prNumber);
  if (!infoRes.ok) {
    io.err(`✗ Failed to fetch PR #${prNumber}`);
    return 1;
  }
  io.out(`▸ PR: ${infoRes.value.title} (branch: ${infoRes.value.headRefName})`);
  const diffRes = await ports.reader.getPrDiff(prNumber);
  if (!diffRes.ok) {
    io.err(`✗ Failed to get PR diff for #${prNumber}`);
    return 1;
  }
  const analysis = analyzePrDiff(diffRes.value);
  io.out(
    `▸ Diff analysis: ${analysis.fileCount} files, +${analysis.additions}/-${analysis.deletions} lines`,
  );
  const key = idempotencyKey(
    "pr-review",
    String(prNumber),
    infoRes.value.headRefOid || String(ports.now()),
  );
  const posted = await withPrLease(ports.durability, ports.now(), (fence) =>
    ports.writer.postPrComment(fence, key, prNumber, buildReviewComment(analysis)),
  );
  if (!posted.ok) io.out("⚠ Failed to post review comment");
  io.out(`✓ Review complete for PR #${prNumber} (${analysis.issuesFound} issues found)`);
  await emitPrEvent(ports, "pr.review_complete", {
    pr: prNumber,
    issues_found: analysis.issuesFound,
  });
  return 0;
}

async function executeMerge(
  prNumber: number,
  info: { readonly headRefOid: string; readonly body: string },
  tier: string,
  ports: PrLifecyclePorts,
  io: PrOutputIO,
): Promise<number> {
  const shortSha = info.headRefOid.slice(0, 7);
  io.out(`▸ Merging PR #${prNumber} with squash (tier: ${tier}, head: ${shortSha})...`);
  const merged = await withPrLease(ports.durability, ports.now(), (fence) =>
    ports.writer.mergePullRequest(
      fence,
      idempotencyKey("pr-merge", String(prNumber), info.headRefOid),
      prNumber,
    ),
  );
  if (!merged.ok) {
    io.err(`✗ Failed to merge PR #${prNumber}`);
    await emitPrEvent(ports, "pr.merge_failed", { pr: prNumber, reason: "merge_command_failed" });
    return 1;
  }
  io.out(`✓ PR #${prNumber} merged and branch deleted`);
  await emitPrEvent(ports, "pr.merged", { pr: prNumber, risk_tier: tier, head_sha: shortSha });
  const issue = extractOriginatingIssue(info.body);
  if (issue !== null) await postIssueFeedback(issue, prNumber, ports, io);
  return 0;
}

async function runMerge(
  prNumber: number,
  ports: PrLifecyclePorts,
  io: PrOutputIO,
): Promise<number> {
  io.out(`▸ Attempting auto-merge of PR #${prNumber}...`);
  if (!ports.config.readPrLifecycleConfig().autoMergeEnabled) {
    io.out("⚠ Auto-merge is disabled in configuration");
    return 1;
  }
  const infoRes = await ports.reader.getPrInfo(prNumber);
  if (!infoRes.ok) {
    io.err(`✗ Failed to fetch PR #${prNumber}`);
    return 1;
  }
  const info = infoRes.value;
  if (info.state !== "OPEN") {
    io.out(`⚠ PR #${prNumber} is ${info.state} — skipping merge`);
    return 0;
  }
  if (!(await validateHeadEvidence(prNumber, info, ports, io))) return 1;
  const filesRes = await ports.reader.getPrChangedFiles(prNumber);
  const tier = computeRiskTier(filesRes.ok ? filesRes.value : [], ports.config.readRiskTierRules());
  io.out(`▸ Risk tier: ${tier}`);
  if (!(await checkMergeBlockers(prNumber, info, ports, io))) return 1;
  return executeMerge(prNumber, info, tier, ports, io);
}

async function runCleanup(ports: PrLifecyclePorts, io: PrOutputIO): Promise<number> {
  io.out("▸ Cleaning up stale pull requests...");
  const staleMs = ports.config.readPrLifecycleConfig().staleDays * 86_400_000;
  const listRes = await ports.reader.listOpenPrs();
  let closed = 0;
  for (const pr of listRes.ok ? listRes.value : []) {
    if (!isShipwrightPrTitle(pr.title)) continue;
    const createdMs = Date.parse(pr.createdAt);
    if (!Number.isFinite(createdMs) || ports.now() - createdMs <= staleMs) continue;
    const ageDays = Math.floor((ports.now() - createdMs) / 86_400_000);
    io.out(`▸ Closing stale PR #${pr.number}: ${pr.title} (${ageDays} days old)`);
    const closeRes = await withPrLease(ports.durability, ports.now(), async (fence) => {
      await ports.writer.postPrComment(
        fence,
        idempotencyKey("pr-stale-comment", String(pr.number), String(ageDays)),
        pr.number,
        buildStaleCloseComment(pr.number, ageDays),
      );
      return ports.writer.closePullRequest(
        fence,
        idempotencyKey("pr-stale-close", String(pr.number)),
        pr.number,
        false,
      );
    });
    if (closeRes.ok) {
      io.out(`✓ Closed PR #${pr.number}`);
      closed += 1;
      await emitPrEvent(ports, "pr.closed_stale", { pr: pr.number, age_days: ageDays });
    }
  }
  io.out(closed === 0 ? "▸ No stale PRs found" : `✓ Cleaned up ${closed} stale PR(s)`);
  return 0;
}

async function runStatus(ports: PrLifecyclePorts, io: PrOutputIO): Promise<number> {
  const listRes = await ports.reader.listOpenPrs();
  io.out(renderPrStatus(listRes.ok ? listRes.value : [], ports.now()));
  return 0;
}

async function runPatrol(ports: PrLifecyclePorts, io: PrOutputIO): Promise<number> {
  io.out("▸ Running PR lifecycle patrol...");
  const listRes = await ports.reader.listOpenPrs();
  const prs = listRes.ok ? listRes.value : [];
  io.out("▸ Phase 1: Reviewing open PRs...");
  for (const pr of prs) await runReview(pr.number, ports, io);
  io.out("▸ Phase 2: Attempting auto-merges...");
  for (const pr of prs) await runMerge(pr.number, ports, io);
  io.out("▸ Phase 3: Cleaning up stale PRs...");
  await runCleanup(ports, io);
  io.out("✓ PR lifecycle patrol complete");
  await emitPrEvent(ports, "pr_patrol.complete", {});
  return 0;
}

export async function runPrCommand(
  args: readonly string[],
  ports: PrLifecyclePorts,
  io: PrOutputIO,
): Promise<number> {
  const opts = parsePrArgs(args);
  if (opts.subcommand === "help") {
    io.out(renderPrHelp());
    return 0;
  }
  if (opts.subcommand === "review" || opts.subcommand === "merge") {
    if (opts.prNumber === undefined) {
      io.err("✗ PR number required");
      io.out(renderPrHelp());
      return 1;
    }
    return opts.subcommand === "review"
      ? runReview(opts.prNumber, ports, io)
      : runMerge(opts.prNumber, ports, io);
  }
  if (opts.subcommand === "cleanup") return runCleanup(ports, io);
  if (opts.subcommand === "status") return runStatus(ports, io);
  if (opts.subcommand === "patrol") return runPatrol(ports, io);
  io.err(`✗ Unknown command: ${opts.rawSubcommand}`);
  io.out(renderPrHelp());
  return 1;
}
