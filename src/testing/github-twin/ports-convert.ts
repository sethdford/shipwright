import type { CheckRun, PrComment } from "../../contexts/delivery";
import type { RunOutcome } from "../../contexts/orchestration";
import type { PullCommit, PullRecord } from "../../contexts/quality";
import type { AdapterError } from "../../shared/kernel/ports";
import { err, type Result } from "../../shared/kernel/result";
import type {
  TwinCheckRun,
  TwinComment,
  TwinCommitStatus,
  TwinInlineComment,
  TwinPull,
  TwinReview,
} from "./types";

const FAILED_CONCLUSIONS = new Set(["failure", "timed_out", "startup_failure"]);

export const STATUS_MAP: Record<
  TwinCommitStatus["state"],
  Pick<CheckRun, "status" | "conclusion">
> = {
  pending: { status: "in_progress", conclusion: null },
  success: { status: "completed", conclusion: "success" },
  failure: { status: "completed", conclusion: "failure" },
  error: { status: "completed", conclusion: "failure" },
};

export function toRunOutcome(conclusion: string | null): RunOutcome {
  if (conclusion === "success") return "success";
  return FAILED_CONCLUSIONS.has(conclusion ?? "") ? "failure" : "cancelled";
}

export function toCheckRun(run: TwinCheckRun): CheckRun {
  return {
    name: run.name,
    status: run.status,
    conclusion: run.conclusion,
    jobId: run.app === "github-actions" ? run.id : null,
    app: run.app,
  };
}

const inlineToComment = (c: TwinInlineComment): PrComment => ({
  id: c.id,
  kind: "inline",
  author: c.author,
  association: c.association,
  body: c.body,
  path: c.path,
  line: c.line,
  inReplyTo: c.inReplyTo,
  outdated: c.subjectType !== "file" && c.position === null,
  reviewState: null,
  createdAt: c.createdAt,
  isBot: c.isBot,
});

const reviewToComment = (r: TwinReview): PrComment => ({
  id: r.id,
  kind: "review",
  author: r.author,
  association: r.association,
  body: r.body,
  path: null,
  line: null,
  inReplyTo: null,
  outdated: false,
  reviewState: r.state,
  createdAt: r.submittedAt,
  isBot: r.isBot,
});

const convToComment = (c: TwinComment): PrComment => ({
  id: c.id,
  kind: "conversation",
  author: c.author,
  association: c.association,
  body: c.body,
  path: null,
  line: null,
  inReplyTo: null,
  outdated: false,
  reviewState: null,
  createdAt: c.createdAt,
  isBot: c.isBot,
});

export function toPrComments(pull: TwinPull): PrComment[] {
  return [
    ...pull.inlineComments.map(inlineToComment),
    ...pull.reviews.map(reviewToComment),
    ...pull.comments.map(convToComment),
  ].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function toPullRecord(p: TwinPull): PullRecord {
  return {
    number: p.number,
    title: p.title,
    body: p.body,
    headRef: p.headRef,
    labels: p.labels,
    createdAtMs: Date.parse(p.createdAt) || 0,
    mergedAtMs: p.mergedAt ? Date.parse(p.mergedAt) : null,
    closedAtMs: p.closedAt ? Date.parse(p.closedAt) : null,
    commits: [],
    mergeSha: p.mergeSha,
  };
}

export function toPullCommit(c: TwinPull["commits"][number]): PullCommit {
  return {
    identities: c.authors.flatMap((a) => [a.login ?? "", a.name ?? "", a.email ?? ""]),
    atMs: Date.parse(c.committedDate) || 0,
  };
}

export function isApproved(pull: TwinPull): boolean {
  const latest = new Map<string, string>();
  for (const r of pull.reviews) latest.set(r.author.toLowerCase(), r.state);
  const states = [...latest.values()];
  return states.includes("APPROVED") && !states.includes("CHANGES_REQUESTED");
}

export function notFound(what: string): Result<never, AdapterError> {
  return err({ kind: "not_found", message: `${what} not found` });
}
