import type {
  AddCheckRunInput,
  AddCommentInput,
  AddInlineInput,
  AddReviewInput,
  AddWorkflowRunInput,
  CreateIssueInput,
  CreatePullInput,
} from "./store-inputs";
import type {
  TwinCheckRun,
  TwinComment,
  TwinInlineComment,
  TwinIssue,
  TwinPull,
  TwinReview,
  TwinWorkflowRun,
} from "./types";

const DEFAULT_WORKFLOW = "shipwright-pipeline.yml";

export function buildIssue(
  num: number,
  input: CreateIssueInput,
  login: string,
  nowIso: string,
): TwinIssue {
  return {
    number: num,
    title: input.title,
    body: input.body ?? "",
    state: input.state ?? "open",
    author: input.author ?? login,
    labels: [...(input.labels ?? [])],
    createdAt: input.createdAt ?? nowIso,
    closedAt: input.state === "closed" ? nowIso : null,
    comments: [],
  };
}

export function buildPull(
  num: number,
  input: CreatePullInput,
  login: string,
  nowIso: string,
): TwinPull {
  return {
    number: num,
    title: input.title,
    body: input.body ?? "",
    state: "open",
    author: input.author ?? login,
    labels: [...(input.labels ?? [])],
    draft: input.draft ?? false,
    headSha: input.headSha,
    baseSha: input.baseSha,
    headRef: input.headRef,
    mergeSha: null,
    crossRepository: input.crossRepository ?? false,
    createdAt: input.createdAt ?? nowIso,
    mergedAt: null,
    closedAt: null,
    files: [...(input.files ?? [])],
    commits: [...(input.commits ?? [])],
    reviews: [],
    inlineComments: [],
    comments: [],
  };
}

export function buildComment(
  id: number,
  input: AddCommentInput,
  login: string,
  nowIso: string,
): TwinComment {
  return {
    id,
    author: input.author ?? login,
    association: input.association ?? "MEMBER",
    isBot: input.isBot ?? false,
    body: input.body,
    createdAt: input.createdAt ?? nowIso,
  };
}

export function buildReview(
  id: number,
  input: AddReviewInput,
  login: string,
  nowIso: string,
): TwinReview {
  return {
    id,
    author: input.author ?? login,
    association: input.association ?? "MEMBER",
    isBot: input.isBot ?? false,
    state: input.state,
    body: input.body ?? "",
    submittedAt: input.submittedAt ?? nowIso,
  };
}

export function buildInlineComment(
  id: number,
  input: AddInlineInput,
  login: string,
  nowIso: string,
): TwinInlineComment {
  return {
    id,
    author: input.author ?? login,
    association: input.association ?? "MEMBER",
    isBot: input.isBot ?? false,
    body: input.body,
    path: input.path,
    line: input.line ?? null,
    position: input.position === undefined ? 1 : input.position,
    subjectType: input.subjectType ?? "line",
    inReplyTo: input.inReplyTo ?? null,
    createdAt: input.createdAt ?? nowIso,
  };
}

export function buildCheckRun(id: number, input: AddCheckRunInput): TwinCheckRun {
  return {
    id: input.id ?? id,
    name: input.name,
    headSha: input.headSha,
    status: input.status,
    conclusion: input.conclusion ?? null,
    app: input.app ?? "github-actions",
    log: input.log ?? "",
  };
}

export function buildWorkflowRun(
  id: number,
  input: AddWorkflowRunInput,
  nowIso: string,
): TwinWorkflowRun {
  return {
    databaseId: input.databaseId ?? id,
    workflow: input.workflow ?? DEFAULT_WORKFLOW,
    status: input.status,
    conclusion: input.conclusion ?? null,
    createdAt: input.createdAt ?? nowIso,
    startedAt: input.startedAt ?? nowIso,
    updatedAt: input.updatedAt ?? nowIso,
  };
}
