/**
 * Data model for the in-process hermetic GitHub digital twin (#8637).
 * Covers issues, labels, comments, pull requests, reviews, inline threads,
 * check runs, commit statuses, Actions jobs/logs, and workflow runs.
 */

export interface TwinLabel {
  readonly name: string;
  readonly color: string;
  readonly description: string;
}

export interface TwinComment {
  readonly id: number;
  readonly author: string;
  readonly association: string;
  readonly isBot: boolean;
  readonly body: string;
  readonly createdAt: string;
}

export interface TwinIssue {
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly state: "open" | "closed";
  readonly author: string;
  readonly labels: readonly string[];
  readonly createdAt: string;
  readonly closedAt: string | null;
  readonly comments: readonly TwinComment[];
}

export type TwinReviewState = "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED" | "DISMISSED";

export interface TwinReview {
  readonly id: number;
  readonly author: string;
  readonly association: string;
  readonly isBot: boolean;
  readonly state: TwinReviewState;
  readonly body: string;
  readonly submittedAt: string;
}

export interface TwinInlineComment {
  readonly id: number;
  readonly author: string;
  readonly association: string;
  readonly isBot: boolean;
  readonly body: string;
  readonly path: string;
  readonly line: number | null;
  readonly position: number | null;
  readonly subjectType: "line" | "file";
  readonly inReplyTo: number | null;
  readonly createdAt: string;
}

export interface TwinPullAuthor {
  readonly login?: string;
  readonly name?: string;
  readonly email?: string;
}

export interface TwinPullCommit {
  readonly sha: string;
  readonly committedDate: string;
  readonly authors: readonly TwinPullAuthor[];
}

export interface TwinPullFile {
  readonly filename: string;
  readonly additions: number;
  readonly deletions: number;
}

export interface TwinPull {
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly state: "open" | "closed" | "merged";
  readonly author: string;
  readonly labels: readonly string[];
  readonly draft: boolean;
  readonly headSha: string;
  readonly baseSha: string;
  readonly headRef: string;
  readonly mergeSha: string | null;
  readonly crossRepository: boolean;
  readonly createdAt: string;
  readonly mergedAt: string | null;
  readonly closedAt: string | null;
  readonly files: readonly TwinPullFile[];
  readonly commits: readonly TwinPullCommit[];
  readonly reviews: readonly TwinReview[];
  readonly inlineComments: readonly TwinInlineComment[];
  readonly comments: readonly TwinComment[];
}

export interface TwinCheckRun {
  readonly id: number;
  readonly name: string;
  readonly headSha: string;
  readonly status: "queued" | "in_progress" | "completed";
  readonly conclusion: string | null;
  readonly app: string;
  readonly log: string;
}

export interface TwinCommitStatus {
  readonly context: string;
  readonly headSha: string;
  readonly state: "pending" | "success" | "failure" | "error";
}

export interface TwinWorkflowRun {
  readonly databaseId: number;
  readonly workflow: string;
  readonly status: "queued" | "in_progress" | "completed";
  readonly conclusion: string | null;
  readonly createdAt: string;
  readonly startedAt: string;
  readonly updatedAt: string;
}

export interface TwinEvent {
  readonly kind: string;
  readonly at: string;
  readonly detail: Readonly<Record<string, unknown>>;
}

export interface TwinOptions {
  readonly repo?: string;
  readonly login?: string;
  readonly now?: () => number;
  readonly permissions?: Readonly<Record<string, string>>;
}
