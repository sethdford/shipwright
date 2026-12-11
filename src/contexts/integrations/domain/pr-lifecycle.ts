export type PrSubcommand =
  | "review"
  | "merge"
  | "cleanup"
  | "status"
  | "patrol"
  | "help"
  | "unknown";

export interface PrCliOptions {
  readonly subcommand: PrSubcommand;
  readonly rawSubcommand: string;
  readonly prNumber?: number;
  readonly rawArg?: string;
}

export interface PrReviewRecord {
  readonly state: string;
  readonly submittedAt?: string;
}

export interface PrCheckRollupItem {
  readonly state?: string;
  readonly conclusion?: string;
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
  readonly statusCheckRollup: readonly PrCheckRollupItem[];
  readonly reviews: readonly PrReviewRecord[];
  readonly latestCommitDate: string;
}

export interface PrListItem {
  readonly number: number;
  readonly title: string;
  readonly state: string;
  readonly createdAt: string;
  readonly reviewDecision: string;
  readonly statusCheckRollup: readonly PrCheckRollupItem[];
}

export interface CommitCheckRun {
  readonly status: string;
  readonly conclusion: string | null;
}

export interface RiskTierRules {
  readonly critical?: readonly string[];
  readonly high?: readonly string[];
  readonly medium?: readonly string[];
}

export interface PrDiffAnalysis {
  readonly fileCount: number;
  readonly additions: number;
  readonly deletions: number;
  readonly warnings: readonly string[];
  readonly issuesFound: number;
}

const KNOWN_SUBS = new Set(["review", "merge", "cleanup", "status", "patrol", "help"]);

export function parsePrArgs(args: readonly string[]): PrCliOptions {
  const raw = args[0] ?? "help";
  if (raw === "--help" || raw === "-h") {
    return { subcommand: "help", rawSubcommand: raw };
  }
  const subcommand: PrSubcommand = KNOWN_SUBS.has(raw) ? (raw as PrSubcommand) : "unknown";
  const rawArg = args[1];
  const parsedNum = rawArg && /^\d+$/.test(rawArg) ? Number.parseInt(rawArg, 10) : undefined;
  return {
    subcommand,
    rawSubcommand: raw,
    ...(parsedNum !== undefined ? { prNumber: parsedNum } : {}),
    ...(rawArg !== undefined ? { rawArg } : {}),
  };
}

export function analyzePrDiff(diff: string): PrDiffAnalysis {
  const lines = diff.split(/\r?\n/);
  let fileCount = 0;
  let additions = 0;
  let deletions = 0;
  for (const line of lines) {
    if (line.startsWith("diff --git")) fileCount += 1;
    if (line.startsWith("+")) additions += 1;
    if (line.startsWith("-")) deletions += 1;
  }
  const warnings: string[] = [];
  if (/(HACK|TODO|FIXME|XXX|BROKEN|DEBUG)/.test(diff)) {
    warnings.push("- Found HACK/TODO/FIXME markers in code");
  }
  if (/console\.(log|warn|error)\(/.test(diff)) {
    warnings.push("- Found console.log statements (should use proper logging)");
  }
  if (additions > 500) {
    warnings.push(`- Large addition (${additions} lines) — consider splitting into smaller PRs`);
  }
  if (fileCount > 20) {
    warnings.push(`- Many files changed (${fileCount}) — consider splitting`);
  }
  return { fileCount, additions, deletions, warnings, issuesFound: warnings.length };
}

export function buildReviewComment(analysis: PrDiffAnalysis): string {
  const header = [
    "## Shipwright Auto-Review",
    "",
    "**Status:** Review complete",
    `**Files changed:** ${analysis.fileCount}`,
    `**Lines added/removed:** +${analysis.additions}/-${analysis.deletions}`,
    "",
  ];
  if (analysis.issuesFound > 0) {
    return [...header, `**Issues found:** ${analysis.issuesFound}`, ...analysis.warnings].join(
      "\n",
    );
  }
  return [...header, "**Issues found:** 0", "✓ No concerning patterns detected"].join("\n");
}

export function extractOriginatingIssue(body: string): number | null {
  const match = body.match(/(?:closes|fixes|resolves)\s+#(\d+)/i);
  return match?.[1] ? Number.parseInt(match[1], 10) : null;
}

function globToRegex(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "__DOUBLESTAR__")
    .replace(/\*/g, "[^/]*")
    .replace(/__DOUBLESTAR__/g, ".*");
  return new RegExp(`^${escaped}$`);
}

function matchesAny(files: readonly string[], patterns?: readonly string[]): boolean {
  if (!patterns || patterns.length === 0) return false;
  const regexes = patterns.filter(Boolean).map(globToRegex);
  return files.some((f) => regexes.some((re) => re.test(f)));
}

export function computeRiskTier(
  changedFiles: readonly string[],
  rules: RiskTierRules | null,
): "critical" | "high" | "medium" | "low" {
  if (!rules) return "medium";
  if (changedFiles.length === 0) return "low";
  if (matchesAny(changedFiles, rules.critical)) return "critical";
  if (matchesAny(changedFiles, rules.high)) return "high";
  if (matchesAny(changedFiles, rules.medium)) return "medium";
  return "low";
}

export function evaluateCheckRunsForHead(runs: readonly CommitCheckRun[]): {
  readonly verdict: "ok" | "no_checks" | "failed" | "pending";
  readonly total: number;
  readonly failed: number;
  readonly pending: number;
} {
  if (runs.length === 0) return { verdict: "no_checks", total: 0, failed: 0, pending: 0 };
  const failed = runs.filter(
    (r) => r.conclusion === "failure" || r.conclusion === "cancelled",
  ).length;
  const pending = runs.filter((r) => r.status !== "completed").length;
  if (failed > 0) return { verdict: "failed", total: runs.length, failed, pending };
  if (pending > 0) return { verdict: "pending", total: runs.length, failed, pending };
  return { verdict: "ok", total: runs.length, failed: 0, pending: 0 };
}

export function countStaleApprovals(
  reviews: readonly PrReviewRecord[],
  latestCommitDate: string,
): number {
  if (!latestCommitDate) return 0;
  return reviews.filter(
    (r) =>
      r.state === "APPROVED" && r.submittedAt !== undefined && r.submittedAt < latestCommitDate,
  ).length;
}

export function hasFailingRollup(rollup: readonly PrCheckRollupItem[]): boolean {
  if (rollup.length === 0) return true;
  return rollup.some((item) => /failure|error/i.test(item.state ?? item.conclusion ?? ""));
}

export function isShipwrightPrTitle(title: string): boolean {
  return /(pipeline|issue|shipwright)/i.test(title);
}

export function formatPrAge(createdAtIso: string, nowMs: number): string {
  const createdMs = Date.parse(createdAtIso);
  if (!Number.isFinite(createdMs)) return "0h";
  const hours = Math.max(0, Math.floor((nowMs - createdMs) / 3_600_000));
  return hours > 24 ? `${Math.floor(hours / 24)}d` : `${hours}h`;
}

export function renderPrStatus(prs: readonly PrListItem[], nowMs: number): string {
  const lines = ["▸ Shipwright Pull Requests Status", ""];
  if (prs.length === 0) {
    lines.push("No open pull requests");
    return lines.join("\n");
  }
  lines.push("PR #\tTitle\tAge\tReviews\tCI Status");
  lines.push("─────────────────────────────────────────────────────────");
  for (const pr of prs) {
    const title = pr.title.slice(0, 40).padEnd(40);
    const age = formatPrAge(pr.createdAt, nowMs).padEnd(5);
    const rev = (pr.reviewDecision || "PENDING").padEnd(10);
    const check = pr.statusCheckRollup[0]?.state ?? "unknown";
    lines.push(`${`#${pr.number}`.padEnd(5)}│ ${title} ${age} ${rev} ${check}`);
  }
  lines.push("");
  lines.push(
    "Legend: APPROVED = Ready to merge | PENDING = Waiting for review | CHANGES_REQUESTED = Needs work",
  );
  return lines.join("\n");
}

export function buildStaleCloseComment(prNumber: number, ageDays: number): string {
  return [
    "## Auto-Closed: Stale PR",
    "",
    `This PR was automatically closed because it has been open for ${ageDays} days without activity.`,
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

export function renderPrHelp(): string {
  return [
    "",
    "shipwright pr <command>",
    "",
    "COMMANDS",
    "  review <number>      Run review pass on a PR (checks code quality, posts findings)",
    "  merge <number>       Attempt auto-merge (checks CI, conflicts, reviews, then merges)",
    "  cleanup              Close stale PRs (older than configured days, default 14)",
    "  status               Show all open Shipwright PRs with lifecycle state",
    "  patrol               Run full PR lifecycle patrol (review + merge + cleanup)",
    "  help                 Show this help",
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
