import type { DaemonPorts } from "../daemon-ports";
import type { DaemonConfig } from "../domain/daemon-config";
import { formatDuration } from "../domain/daemon-metrics";
import { type DispatchRef, dispatchKey } from "./daemon-escalate";
import { appendDaemonEvent } from "./daemon-journal";

async function notifySuccessGithub(
  ports: DaemonPorts,
  config: DaemonConfig,
  dispatch: DispatchRef,
): Promise<void> {
  const remove = [
    "in-progress",
    ...(config.onSuccess.removeLabel ? [config.onSuccess.removeLabel] : []),
  ];
  const add = config.onSuccess.addLabel ? [config.onSuccess.addLabel] : [];
  await ports.githubWriter.updateIssueLabels(
    dispatch.fence,
    dispatchKey("daemon-success-labels", dispatch),
    dispatch.issue,
    { remove, add },
  );
  if (config.onSuccess.closeIssue) {
    await ports.githubWriter.closeIssue(
      dispatch.fence,
      dispatchKey("daemon-success-close", dispatch),
      dispatch.issue,
    );
  }
}

/** The issue's pipeline did its work: labels, the reap event and the queue say so. */
export async function finishIssue(
  ports: DaemonPorts,
  config: DaemonConfig,
  dispatch: DispatchRef,
  durSec: number,
  noGithub: boolean,
): Promise<void> {
  if (!noGithub) await notifySuccessGithub(ports, config, dispatch);
  const at = new Date(ports.now()).toISOString();
  const data = {
    issue: dispatch.issue,
    result: "success",
    duration_s: durSec,
    duration: formatDuration(durSec),
  };
  await ports.durability.journal.append(dispatch.fence, { type: "daemon.reap", at, data });
  await appendDaemonEvent(ports.durability, "daemon.reap", at, data);
  await ports.durability.queue.complete(dispatch.fence, "succeeded");
}

/**
 * What became of the pipeline that an earlier daemon started for this issue. A daemon that died
 * leaves its lease to expire, and a second pipeline would work in the same worktree. A process id
 * is only trusted up to `health.hardLimitS`, because the system reuses them.
 */
async function orphanOf(ports: DaemonPorts, config: DaemonConfig, issue: number) {
  const journal = await ports.durability.journal.read(`issue-${issue}`);
  const last = journal.ok
    ? journal.value.filter((e) => e.type === "daemon.spawn" || e.type === "daemon.reap").at(-1)
    : undefined;
  if (last?.type !== "daemon.spawn" || typeof last.data.pid !== "number") return null;
  const ageMs = ports.now() - Date.parse(last.at);
  const alive =
    ageMs < config.health.hardLimitS * 1000 && (await ports.runtime.isPidAlive(last.data.pid));
  return { alive, ageMs };
}

/**
 * Settles a claimed issue whose pipeline outlived its daemon, and says whether there is nothing
 * to start: the pipeline still runs, or it closed the issue and only the daemon's part is left.
 */
export async function settleOrphan(
  ports: DaemonPorts,
  config: DaemonConfig,
  dispatch: DispatchRef,
  noGithub: boolean,
): Promise<boolean> {
  const orphan = await orphanOf(ports, config, dispatch.issue);
  if (!orphan) return false;
  // The lease stays held, so the issue is looked at again when it expires.
  if (orphan.alive) return true;
  if (noGithub) return false;
  const closed = await ports.issues.isIssueClosed(dispatch.issue);
  if (!closed.ok || !closed.value) return false;
  await ports.workers.cleanupIssue(dispatch.issue);
  await finishIssue(ports, config, dispatch, Math.floor(orphan.ageMs / 1000), noGithub);
  return true;
}
