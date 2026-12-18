/** Pure domain logic for `shipwright review-rerun` (F1 — no I/O). */

export interface ReviewCheckRun {
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
}

export const DEFAULT_RERUN_MARKER = "<!-- shipwright-review-rerun -->";

export type ReviewRerunAction =
  | {
      readonly kind: "request";
      readonly prNumber: string;
      readonly headSha: string;
      readonly reviewAgent: string;
    }
  | { readonly kind: "check"; readonly prNumber: string }
  | {
      readonly kind: "wait";
      readonly prNumber: string;
      readonly headSha: string;
      readonly timeoutMinutes: number;
    }
  | { readonly kind: "help" }
  | { readonly kind: "unknown"; readonly subcommand: string };

export function parseReviewRerunArgs(args: readonly string[]): ReviewRerunAction {
  const [sub = "help", ...rest] = args;
  if (sub === "help" || sub === "--help" || sub === "-h") return { kind: "help" };
  if (sub === "request") {
    return {
      kind: "request",
      prNumber: rest[0] ?? "",
      headSha: rest[1] ?? "",
      reviewAgent: rest[2] || "shipwright",
    };
  }
  if (sub === "check") {
    return { kind: "check", prNumber: rest[0] ?? "" };
  }
  if (sub === "wait") {
    const parsedTimeout = Number.parseInt(rest[2] ?? "20", 10);
    return {
      kind: "wait",
      prNumber: rest[0] ?? "",
      headSha: rest[1] ?? "",
      timeoutMinutes: Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : 20,
    };
  }
  return { kind: "unknown", subcommand: sub };
}

export function hasRerunRequest(
  comments: readonly string[],
  marker: string,
  headSha: string,
): boolean {
  const joined = comments.join("\n");
  return joined.includes(marker) && joined.includes(`sha:${headSha}`);
}

export function buildRerunCommentBody(
  marker: string,
  headSha: string,
  reviewAgent: string,
): string {
  const shortSha = headSha.slice(0, 7);
  return [
    marker,
    `**Review Rerun Requested** (${shortSha})`,
    "",
    `@${reviewAgent} please re-review this PR at the current head.`,
    "",
    `sha:${headSha}`,
    "---",
    "*Canonical rerun request by Shipwright Code Factory. One writer, SHA-deduped.*",
  ].join("\n");
}

export function evaluateReviewChecks(
  checks: readonly ReviewCheckRun[],
): "none" | "pending" | "passed" | "failed" {
  const relevant = checks.filter((c) => /review|code.review/i.test(c.name));
  if (relevant.length === 0) return "none";
  let allComplete = true;
  let anyFailure = false;
  for (const c of relevant) {
    if (c.status !== "completed") allComplete = false;
    if (c.conclusion === "failure" || c.conclusion === "action_required") anyFailure = true;
  }
  if (!allComplete) return "pending";
  return anyFailure ? "failed" : "passed";
}

export function renderReviewRerunHelp(): string {
  return [
    "Usage: shipwright review-rerun <command> [args]",
    "",
    "Commands:",
    "  request <pr#> <sha> [agent]   Post SHA-deduped rerun comment",
    "  check <pr#>                   Check rerun state for current head",
    "  wait <pr#> <sha> [timeout]    Wait for review completion on SHA",
    "",
    "Part of the Code Factory pattern — single canonical rerun writer",
    "with SHA deduplication to prevent duplicate bot comments.",
  ].join("\n");
}
