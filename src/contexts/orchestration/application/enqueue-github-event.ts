/**
 * F2 application use case: enqueue a verified GitHub webhook directly into the durable WorkQueue (#8825).
 * Idempotent under GitHub webhook retries — duplicate open items return `{ status: "deduplicated" }`.
 */
import type { WorkQueue } from "../../../shared/kernel/durability";
import { type GitHubWebhookInput, planGitHubEventIntake } from "../domain/github-event-intake";

export type EnqueueGitHubEventResult =
  | { readonly status: "ping"; readonly reason: string }
  | { readonly status: "ignored"; readonly reason: string }
  | {
      readonly status: "enqueued";
      readonly workId: string;
      readonly pool: string;
      readonly runId: string;
      readonly summary: string;
    }
  | {
      readonly status: "deduplicated";
      readonly pool: string;
      readonly runId: string;
      readonly summary: string;
    }
  | { readonly status: "error"; readonly message: string };

export async function enqueueGitHubEvent(
  input: GitHubWebhookInput,
  queue: WorkQueue,
): Promise<EnqueueGitHubEventResult> {
  const decision = planGitHubEventIntake(input);
  if (decision.action === "ping") {
    return { status: "ping", reason: decision.reason };
  }
  if (decision.action === "ignore") {
    return { status: "ignored", reason: decision.reason };
  }
  const res = await queue.enqueue(decision.item);
  if (res.ok) {
    return {
      status: "enqueued",
      workId: res.value,
      pool: decision.item.pool,
      runId: decision.item.runId,
      summary: decision.summary,
    };
  }
  if (res.error.kind === "duplicate") {
    return {
      status: "deduplicated",
      pool: decision.item.pool,
      runId: decision.item.runId,
      summary: decision.summary,
    };
  }
  return { status: "error", message: res.error.message };
}
