/** Pure F1 domain logic for `shipwright pr` (autonomous PR lifecycle management). */

export type PrCommand =
  | { readonly kind: "help" }
  | { readonly kind: "review"; readonly prNumber: string }
  | { readonly kind: "merge"; readonly prNumber: string }
  | { readonly kind: "cleanup" }
  | { readonly kind: "status" }
  | { readonly kind: "patrol" }
  | { readonly kind: "unknown"; readonly subcommand: string };

export interface PrReviewEntry {
  readonly state: string;
  readonly submittedAt?: string;
}

export interface PrCommitEntry {
  readonly committedDate?: string;
}

export interface PrCommentEntry {
  readonly body?: string;
  readonly createdAt?: string;
}

export interface PrStatusCheckEntry {
  readonly state?: string;
  readonly conclusion?: string | null;
}

export interface PrInfo {
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly state: string;
  readonly headRefName: string;
  readonly baseRefName: string;
  readonly headRefOid: string;
  readonly mergeStateStatus: string;
  readonly reviewDecision: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly statusCheckRollup: readonly PrStatusCheckEntry[];
  readonly reviews: readonly PrReviewEntry[];
  readonly commits: readonly PrCommitEntry[];
  readonly comments?: readonly PrCommentEntry[];
}

export interface PrCheckRun {
  readonly status: string;
  readonly conclusion: string | null;
}

export interface DiffReviewResult {
  readonly fileCount: number;
  readonly lineAdditions: number;
  readonly lineDeletions: number;
  readonly warnings: readonly string[];
}

export type RiskTier = "low" | "medium" | "high" | "critical";

export interface RiskTierRules {
  readonly critical?: readonly string[];
  readonly high?: readonly string[];
  readonly medium?: readonly string[];
  readonly low?: readonly string[];
}

export function parsePrArgs(argv: readonly string[]): PrCommand {
  const [sub, arg] = argv;
  if (!sub || sub === "help" || sub === "--help" || sub === "-h") return { kind: "help" };
  switch (sub) {
    case "review":
      return { kind: "review", prNumber: arg ?? "" };
    case "merge":
      return { kind: "merge", prNumber: arg ?? "" };
    case "cleanup":
      return { kind: "cleanup" };
    case "status":
      return { kind: "status" };
    case "patrol":
      return { kind: "patrol" };
    default:
      return { kind: "unknown", subcommand: sub };
  }
}

export function analyzePrDiff(diff: string): DiffReviewResult {
  const lines = diff.split("\n");
  let fileCount = 0;
  let lineAdditions = 0;
  let lineDeletions = 0;
  for (const line of lines) {
    if (line.startsWith("diff --git")) fileCount++;
    if (line.startsWith("+")) lineAdditions++;
    if (line.startsWith("-")) lineDeletions++;
  }
  const warnings: string[] = [];
  if (/(HACK|TODO|FIXME|XXX|BROKEN|DEBUG)/.test(diff)) {
    warnings.push("Found HACK/TODO/FIXME markers in code");
  }
  if (/console\.(log|warn|error)\(/.test(diff)) {
    warnings.push("Found console.log statements (should use proper logging)");
  }
  if (lineAdditions > 500) {
    warnings.push(`Large addition (${lineAdditions} lines) — consider splitting into smaller PRs`);
  }
  if (fileCount > 20) {
    warnings.push(`Many files changed (${fileCount}) — consider splitting`);
  }
  return { fileCount, lineAdditions, lineDeletions, warnings };
}

export function buildReviewCommentBody(result: DiffReviewResult): string {
  const header = [
    "## Shipwright Auto-Review",
    "",
    "**Status:** Review complete",
    `**Files changed:** ${result.fileCount}`,
    `**Lines added/removed:** +${result.lineAdditions}/-${result.lineDeletions}`,
    "",
  ];
  if (result.warnings.length > 0) {
    return [
      ...header,
      `**Issues found:** ${result.warnings.length}`,
      ...result.warnings.map((w) => `- ${w}`),
    ].join("\n");
  }
  return [...header, "**Issues found:** 0", "✓ No concerning patterns detected"].join("\n");
}

export function extractOriginatingIssue(body: string): string | null {
  const match = /(?:closes|fixes|resolves)\s+#(\d+)/i.exec(body);
  return match?.[1] ?? null;
}

export function evaluateHeadChecks(runs: readonly PrCheckRun[]): {
  readonly ok: boolean;
  readonly failed: number;
  readonly pending: number;
  readonly total: number;
} {
  let failed = 0;
  let pending = 0;
  for (const run of runs) {
    if (run.conclusion === "failure" || run.conclusion === "cancelled") failed++;
    if (run.status !== "completed") pending++;
  }
  return { ok: failed === 0 && pending === 0, failed, pending, total: runs.length };
}

export function countStaleApprovals(
  reviews: readonly PrReviewEntry[],
  latestCommitDate: string,
): number {
  if (!latestCommitDate) return 0;
  return reviews.filter(
    (r) =>
      r.state === "APPROVED" &&
      typeof r.submittedAt === "string" &&
      r.submittedAt < latestCommitDate,
  ).length;
}

function globToRegex(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "__DOUBLESTAR__")
    .replace(/\*/g, "[^/]*")
    .replace(/__DOUBLESTAR__/g, ".*");
  return new RegExp(`^${escaped}$`);
}

function matchesAnyPattern(files: readonly string[], patterns?: readonly string[]): boolean {
  if (!patterns || patterns.length === 0) return false;
  for (const pattern of patterns) {
    if (!pattern) continue;
    const re = globToRegex(pattern);
    if (files.some((f) => re.test(f))) return true;
  }
  return false;
}

export function computePrRiskTier(
  changedFiles: readonly string[],
  rules: RiskTierRules | null,
): RiskTier {
  if (!rules) return "medium";
  if (changedFiles.length === 0) return "low";
  if (matchesAnyPattern(changedFiles, rules.critical)) return "critical";
  if (matchesAnyPattern(changedFiles, rules.high)) return "high";
  if (matchesAnyPattern(changedFiles, rules.medium)) return "medium";
  return "low";
}

export function formatPrAge(createdAtIso: string, nowMs: number): string {
  const createdMs = Date.parse(createdAtIso);
  if (!Number.isFinite(createdMs)) return "0h";
  const hours = Math.max(0, Math.floor((nowMs - createdMs) / 3_600_000));
  return hours > 24 ? `${Math.floor(hours / 24)}d` : `${hours}h`;
}

export function buildStaleCloseComment(prNumber: number, ageDays: number): string {
  return [
    "## Auto-Closed: Stale PR",
    "",
    `This PR was automatically closed because nobody has worked on it for ${ageDays} days.`,
    "",
    "If this PR is still needed:",
    `1. Reopen it with \`gh pr reopen ${prNumber}\``,
    "2. Update the branch",
    "3. Request review",
    "",
    "— Shipwright auto-lifecycle manager",
  ].join("\n");
}

export function buildMergeFeedbackComment(prNumber: number): string {
  return [
    "## PR Merged",
    "",
    `The pull request #${prNumber} has been successfully merged into the base branch.`,
    "",
    "**Summary:**",
    "- Squash merged with clean history",
    "- Feature branch deleted",
    "- Ready for deployment",
    "",
    "— Shipwright PR Lifecycle Manager",
  ].join("\n");
}

const PASSED = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);

/** A check run has a conclusion once it ended; a commit status has a state. The worst one counts. */
function checksVerdict(checks: readonly PrStatusCheckEntry[]): string {
  if (checks.length === 0) return "no checks";
  const states = checks.map((c) => (c.conclusion || c.state || "PENDING").toUpperCase());
  const waiting = states.filter((s) => s === "PENDING" || s === "EXPECTED").length;
  const failed = states.filter((s) => !PASSED.has(s)).length - waiting;
  if (failed > 0) return `FAILURE (${failed} of ${states.length})`;
  return waiting > 0 ? `PENDING (${waiting} of ${states.length})` : "SUCCESS";
}

export function renderPrStatusTable(prs: readonly PrInfo[], nowMs: number): string {
  if (prs.length === 0) return "No open pull requests";
  const lines = [
    "PR #\tTitle\tAge\tReviews\tCI Status",
    "─────────────────────────────────────────────────────────",
  ];
  for (const pr of prs) {
    const title = pr.title.slice(0, 40).padEnd(40);
    const age = formatPrAge(pr.createdAt, nowMs).padEnd(5);
    const review = (pr.reviewDecision || "PENDING").padEnd(10);
    const check = checksVerdict(pr.statusCheckRollup);
    const number = `#${pr.number}`.padEnd(5);
    lines.push(`${number}│ ${title} ${age} ${review} ${check}`);
  }
  lines.push(
    "",
    "Legend: APPROVED = Ready to merge | PENDING = Waiting for review | CHANGES_REQUESTED = Needs work",
  );
  return lines.join("\n");
}

export function renderPrHelp(): string {
  return [
    "",
    "shipwright pr <command>",
    "",
    "COMMANDS",
    "  review <number>      Run review pass on a PR (checks code quality, posts findings)",
    "  merge <number>       Attempt auto-merge (checks CI, conflicts, reviews, then merges)",
    "  cleanup               Close stale PRs (older than configured days, default 14)",
    "  status                Show all open Shipwright PRs with lifecycle state",
    "  patrol                Run full PR lifecycle patrol (review + merge + cleanup)",
    "  help                  Show this help",
    "",
    "EXAMPLES",
    "  shipwright pr review 42       # Review PR #42",
    "  shipwright pr merge 42        # Try to merge PR #42",
    "  shipwright pr cleanup         # Close stale PRs",
    "  shipwright pr status          # Show all open PRs",
    "  shipwright pr patrol          # Full lifecycle management",
    "",
  ].join("\n");
}
