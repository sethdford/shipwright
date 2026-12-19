/**
 * Pure event-driven GitHub webhook intake planner (#8825, F1 — zero I/O).
 * Maps GitHub webhook events (`issues`, `pull_request`, `workflow_run`, `ping`)
 * onto durable `WorkQueue` items matching `daemon-worker`'s `daemon:issues` contract,
 * so webhook deliveries and fallback polling deduplicate cleanly via `runId` + `dedupeKey`.
 */
import type { NewWorkItem } from "../../../shared/kernel/durability";

export const DEFAULT_WATCH_LABEL = "shipwright";
export const DAEMON_WEBHOOK_POOL = "daemon:issues";
export const DAEMON_CI_FIX_POOL = "daemon:ci-fix";

export interface GitHubWebhookInput {
  readonly eventType: string;
  readonly deliveryId: string;
  readonly payload: unknown;
  readonly watchLabel?: string;
  readonly defaultTemplate?: string;
  readonly priorityLabels?: readonly string[];
}

export type GitHubIntakeDecision =
  | { readonly action: "ping"; readonly reason: string }
  | { readonly action: "ignore"; readonly reason: string }
  | { readonly action: "enqueue"; readonly item: NewWorkItem; readonly summary: string };

interface RawIssuePayload {
  readonly action?: string;
  readonly repository?: { readonly full_name?: string };
  readonly label?: { readonly name?: string };
  readonly issue?: {
    readonly number?: number;
    readonly title?: string;
    readonly state?: string;
    readonly labels?: ReadonlyArray<{ readonly name?: string }>;
  };
}

interface RawWorkflowPayload {
  readonly action?: string;
  readonly repository?: { readonly full_name?: string };
  readonly workflow_run?: {
    readonly id?: number;
    readonly name?: string;
    readonly conclusion?: string;
    readonly head_branch?: string;
    readonly head_sha?: string;
  };
}

function sanitizeTitle(raw: string | undefined): string {
  return (raw ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, 200);
}

function buildIssueWorkItem(
  issueNum: number,
  raw: RawIssuePayload,
  labels: readonly string[],
  deliveryId: string,
  defaultTemplate: string,
  priorityLabels: readonly string[],
): GitHubIntakeDecision {
  const repo = raw.repository?.full_name ?? "unknown/repo";
  return {
    action: "enqueue",
    summary: `issue #${issueNum} (${repo})`,
    item: {
      pool: DAEMON_WEBHOOK_POOL,
      runId: `issue-${issueNum}`,
      dedupeKey: `issue:${issueNum}:attempt:0`,
      payload: {
        issue: issueNum,
        title: sanitizeTitle(raw.issue?.title),
        template: defaultTemplate,
        priorityLane: labels.some((l) => priorityLabels.includes(l)),
        retryAttempt: 0,
        attempts: [],
        source: "github_webhook",
        deliveryId,
        repository: repo,
      },
    },
  };
}

function planIssueEvent(
  raw: RawIssuePayload,
  deliveryId: string,
  watchLabel: string,
  defaultTemplate: string,
  priorityLabels: readonly string[],
): GitHubIntakeDecision {
  const act = raw.action ?? "";
  const issueNum = raw.issue?.number;
  if (typeof issueNum !== "number" || !Number.isInteger(issueNum) || issueNum <= 0) {
    return { action: "ignore", reason: "missing valid issue number" };
  }
  if (raw.issue?.state === "closed") {
    return { action: "ignore", reason: `issue #${issueNum} is closed` };
  }
  const labels = (raw.issue?.labels ?? [])
    .map((l) => l.name ?? "")
    .filter((name) => name.length > 0);
  const matched =
    (act === "labeled" && raw.label?.name === watchLabel) ||
    (act === "opened" && labels.includes(watchLabel));
  if (!matched) {
    return { action: "ignore", reason: `issues.${act} does not match watch label '${watchLabel}'` };
  }
  return buildIssueWorkItem(issueNum, raw, labels, deliveryId, defaultTemplate, priorityLabels);
}

function planWorkflowRunEvent(raw: RawWorkflowPayload, deliveryId: string): GitHubIntakeDecision {
  const wf = raw.workflow_run;
  if (raw.action !== "completed" || wf?.conclusion !== "failure" || typeof wf.id !== "number") {
    return { action: "ignore", reason: "workflow_run is not a completed failure" };
  }
  const repo = raw.repository?.full_name ?? "unknown/repo";
  const branch = (wf.head_branch ?? "main").slice(0, 120);
  return {
    action: "enqueue",
    summary: `workflow_run #${wf.id} failed on ${branch}`,
    item: {
      pool: DAEMON_CI_FIX_POOL,
      runId: `ci-run-${wf.id}`,
      dedupeKey: `workflow_run:${wf.id}:failure`,
      payload: {
        workflowRunId: wf.id,
        workflowName: sanitizeTitle(wf.name),
        branch,
        headSha: (wf.head_sha ?? "").slice(0, 40),
        repository: repo,
        source: "github_webhook",
        deliveryId,
      },
    },
  };
}

/** Pure planner converting a verified GitHub webhook into a `WorkQueue` decision. */
export function planGitHubEventIntake(input: GitHubWebhookInput): GitHubIntakeDecision {
  const event = input.eventType.trim().toLowerCase();
  if (event === "ping") {
    return { action: "ping", reason: "github webhook ping acknowledged" };
  }
  if (!input.payload || typeof input.payload !== "object") {
    return { action: "ignore", reason: "empty or non-object webhook payload" };
  }
  const watchLabel = input.watchLabel ?? DEFAULT_WATCH_LABEL;
  const defaultTemplate = input.defaultTemplate ?? "autonomous";
  const priorityLabels = input.priorityLabels ?? ["P0", "urgent", "security"];
  if (event === "issues") {
    return planIssueEvent(
      input.payload as RawIssuePayload,
      input.deliveryId,
      watchLabel,
      defaultTemplate,
      priorityLabels,
    );
  }
  if (event === "workflow_run") {
    return planWorkflowRunEvent(input.payload as RawWorkflowPayload, input.deliveryId);
  }
  return { action: "ignore", reason: `unsupported event '${event}'` };
}
