import { type FenceToken, idempotencyKey } from "../../../shared/kernel/durability";
import { redact } from "../../quality";
import type { DaemonPorts } from "../daemon-ports";
import type { DaemonConfig } from "../domain/daemon-config";
import { appendDaemonEvent } from "./daemon-journal";

/** The dispatch a GitHub write belongs to. */
export interface DispatchRef {
  readonly fence: FenceToken;
  readonly issue: number;
  readonly retryAttempt: number;
}

/**
 * Key of one GitHub write of one dispatch. It carries the work item's id, because an issue can be
 * dispatched again later: keyed by issue and attempt alone, every write of that second dispatch
 * would count as already done and be skipped.
 */
export const dispatchKey = (step: string, d: DispatchRef) =>
  idempotencyKey(step, String(d.issue), String(d.retryAttempt), d.fence.workId);

/**
 * The end of the run's log, folded. It holds what the agent and the tests printed, so secrets go,
 * and neither a code fence nor one of Shipwright's own markers in it can mean anything.
 */
export function logBlock(log: string, lines: number): string {
  const kept = lines > 0 ? log.trim().split("\n").slice(-lines).join("\n") : "";
  if (kept === "") return "";
  const inert = redact(kept)
    .replace(/`{3,}/g, "~~~")
    .replace(/<!--|SHIPWRIGHT-/g, "[marker]");
  return `\n\n<details><summary>The end of its log</summary>\n\n\`\`\`text\n${inert}\n\`\`\`\n\n</details>`;
}

/**
 * Final failure (docs/safety-runbook.md): the issue loses the watch label, so the next poll does
 * not queue it again with a fresh retry count, and a person relabels it to run it again.
 */
export async function escalateFailure(
  ports: DaemonPorts,
  config: DaemonConfig,
  dispatch: DispatchRef,
  cls: string,
  reason: string,
  noGithub: boolean,
  log = "",
): Promise<void> {
  if (!noGithub) {
    await ports.githubWriter.updateIssueLabels(
      dispatch.fence,
      dispatchKey("daemon-fail-labels", dispatch),
      dispatch.issue,
      {
        remove: ["in-progress", config.watchLabel],
        add: config.onFailure.addLabel ? [config.onFailure.addLabel] : [],
      },
    );
    await ports.githubWriter.commentOnIssue(
      dispatch.fence,
      dispatchKey("daemon-fail-comment", dispatch),
      dispatch.issue,
      `Shipwright daemon failed on issue #${dispatch.issue} (${cls}): ${reason}\n\nTo run it again, add the \`${config.watchLabel}\` label.${logBlock(log, config.onFailure.commentLogLines)}`,
    );
  }
  await ports.durability.queue.complete(dispatch.fence, "failed");
}

/** Gives a stopped job's issue back: without `in-progress`, the next daemon picks it up again. */
export async function releaseIssue(
  ports: DaemonPorts,
  dispatch: DispatchRef,
  noGithub: boolean,
): Promise<void> {
  if (!noGithub) {
    await ports.githubWriter.updateIssueLabels(
      dispatch.fence,
      dispatchKey("daemon-release", dispatch),
      dispatch.issue,
      { remove: ["in-progress"] },
    );
  }
  await ports.durability.queue.complete(dispatch.fence, "failed");
}

/**
 * A person stopped the run. That is no failure: nothing starts again, and it does not count toward
 * the pause after failures in a row.
 */
export async function endStoppedRun(
  ports: DaemonPorts,
  config: DaemonConfig,
  dispatch: DispatchRef,
  why: { readonly reason: string; readonly durSec: number },
  noGithub: boolean,
): Promise<void> {
  const at = new Date(ports.now()).toISOString();
  const data = { issue: dispatch.issue, result: "rejected", duration_s: why.durSec };
  await ports.durability.journal.append(dispatch.fence, { type: "daemon.reap", at, data });
  await appendDaemonEvent(ports, "daemon.reap", at, data);
  if (!noGithub) {
    await ports.githubWriter.updateIssueLabels(
      dispatch.fence,
      dispatchKey("daemon-rejected-labels", dispatch),
      dispatch.issue,
      { remove: ["in-progress", config.watchLabel], add: [] },
    );
    await ports.githubWriter.commentOnIssue(
      dispatch.fence,
      dispatchKey("daemon-rejected-comment", dispatch),
      dispatch.issue,
      `A person stopped the pipeline of issue #${dispatch.issue}: ${why.reason}\n\nA pull request that it opened stays open. To start over, add the \`${config.watchLabel}\` label.`,
    );
  }
  await ports.durability.queue.complete(dispatch.fence, "succeeded");
}
