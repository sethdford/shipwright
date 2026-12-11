import type {
  TwinCheckRun,
  TwinPullCommit,
  TwinPullFile,
  TwinReviewState,
  TwinWorkflowRun,
} from "./types";

export interface CreateIssueInput {
  readonly title: string;
  readonly body?: string;
  readonly author?: string;
  readonly labels?: readonly string[];
  readonly state?: "open" | "closed";
  readonly createdAt?: string;
}

export interface CreatePullInput {
  readonly title: string;
  readonly body?: string;
  readonly author?: string;
  readonly labels?: readonly string[];
  readonly draft?: boolean;
  readonly headSha: string;
  readonly baseSha: string;
  readonly headRef: string;
  readonly crossRepository?: boolean;
  readonly files?: readonly TwinPullFile[];
  readonly commits?: readonly TwinPullCommit[];
  readonly createdAt?: string;
}

export interface AddCommentInput {
  readonly body: string;
  readonly author?: string;
  readonly association?: string;
  readonly isBot?: boolean;
  readonly createdAt?: string;
}

export interface AddReviewInput {
  readonly state: TwinReviewState;
  readonly body?: string;
  readonly author?: string;
  readonly association?: string;
  readonly isBot?: boolean;
  readonly submittedAt?: string;
}

export interface AddInlineInput {
  readonly body: string;
  readonly path: string;
  readonly line?: number | null;
  readonly position?: number | null;
  readonly subjectType?: "line" | "file";
  readonly inReplyTo?: number | null;
  readonly author?: string;
  readonly association?: string;
  readonly isBot?: boolean;
  readonly createdAt?: string;
}

export interface AddCheckRunInput {
  readonly name: string;
  readonly headSha: string;
  readonly status: TwinCheckRun["status"];
  readonly conclusion?: string | null;
  readonly app?: string;
  readonly log?: string;
  readonly id?: number;
}

export interface AddWorkflowRunInput {
  readonly workflow?: string;
  readonly status: TwinWorkflowRun["status"];
  readonly conclusion?: string | null;
  readonly createdAt?: string;
  readonly startedAt?: string;
  readonly updatedAt?: string;
  readonly databaseId?: number;
}
