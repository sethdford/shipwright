import type { FenceToken, IdempotencyKey } from "../../shared/kernel/durability";
import type { AdapterError } from "../../shared/kernel/ports";
import type { Result } from "../../shared/kernel/result";

export interface IncidentReport {
  readonly title: string;
  readonly body: string;
}
export type IncidentAction = "created" | "commented" | "unchanged";
export interface IncidentOutcome {
  readonly issue: number;
  readonly action: IncidentAction;
}

/**
 * GitHub side effects (rule F10). Every method takes a live `FenceToken` and an `IdempotencyKey`,
 * checks the fence in `SideEffects`, and reconciles before it acts so a retried or concurrent call
 * never writes twice for the same key. Implemented only in `src/adapters/github/gh-github-writer.ts`.
 */
export interface GithubWriter {
  /**
   * Keeps one open incident issue: creates it, or comments on the open one, once per `key`.
   * A key already recorded in `SideEffects` or on the open incident is `unchanged`.
   */
  ensureIncident(
    fence: FenceToken,
    key: IdempotencyKey,
    report: IncidentReport,
  ): Promise<Result<IncidentOutcome, AdapterError>>;
}

/** One proof run's artifacts (ADR-0019): files under `dir`, published under `prefix`. */
export interface ProofUpload {
  readonly repoRoot: string;
  readonly dir: string;
  /** Paths relative to `dir`, already checked to be inside it. */
  readonly files: readonly string[];
  /** Folder on the proof branch, e.g. "feat-login/2026-11-26T21-30-00Z". */
  readonly prefix: string;
}

export interface ProofPublished {
  readonly commit: string;
  /** Where the files are served, ending in "/". */
  readonly baseUrl: string;
  readonly action: "created" | "unchanged";
}

/**
 * Pushes proof artifacts to the repository's `shipwright-proof` branch (rule F10: a GitHub side
 * effect, fenced and keyed). Each run adds one commit whose tree holds only that run's files, on
 * top of the branch tip, so URLs by commit stay valid and the tip stays small. Requires a live
 * `FenceToken` and `IdempotencyKey` checked via `SideEffects`; the same key finds the earlier
 * commit instead of pushing twice.
 */
export interface ProofBranchWriter {
  publishProof(
    fence: FenceToken,
    key: IdempotencyKey,
    upload: ProofUpload,
  ): Promise<Result<ProofPublished, AdapterError>>;
}

/** Exchanges a signed GitHub App JWT for a short-lived installation access token (rule F10). */
export interface GithubAppAuth {
  mintInstallationToken(jwt: string, installationId: string): Promise<Result<string, AdapterError>>;
}

/** Signs in as the GitHub App, and checks who sent a webhook. */
export interface GithubAppPort {
  installationToken(app: {
    readonly appId: string;
    readonly installationId: string;
    readonly privateKey: string;
  }): Promise<Result<string, AdapterError>>;
  /** `signature` is GitHub's `X-Hub-Signature-256` header. */
  signatureMatches(body: string, signature: string, secret: string): boolean;
}

export type DaemonWriteOutcome = "done" | "unchanged";

export interface IssueLabelUpdate {
  readonly add?: readonly string[];
  readonly remove?: readonly string[];
}

export interface NewPatrolIssue {
  readonly title: string;
  readonly body: string;
  readonly labels: readonly string[];
}

/**
 * Fenced, idempotent GitHub writes used by `shipwright daemon` (rule F10, ADR-0005).
 * Every write requires a live `FenceToken` and `IdempotencyKey` recorded in `SideEffects`.
 */
export interface DaemonGithubWriter {
  updateIssueLabels(
    fence: FenceToken,
    key: IdempotencyKey,
    issue: number,
    labels: IssueLabelUpdate,
  ): Promise<Result<DaemonWriteOutcome, AdapterError>>;
  commentOnIssue(
    fence: FenceToken,
    key: IdempotencyKey,
    issue: number,
    body: string,
  ): Promise<Result<DaemonWriteOutcome, AdapterError>>;
  closeIssue(
    fence: FenceToken,
    key: IdempotencyKey,
    issue: number,
    comment?: string,
  ): Promise<Result<DaemonWriteOutcome, AdapterError>>;
  closePullRequest(
    fence: FenceToken,
    key: IdempotencyKey,
    pr: number,
    deleteBranch: boolean,
  ): Promise<Result<DaemonWriteOutcome, AdapterError>>;
  createPatrolIssue(
    fence: FenceToken,
    key: IdempotencyKey,
    input: NewPatrolIssue,
  ): Promise<Result<IncidentOutcome, AdapterError>>;
}
