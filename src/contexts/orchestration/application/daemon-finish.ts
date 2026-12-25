import { issueName, issueRunId } from "../../../shared/kernel/run-signals";
import { formatDuration } from "../../../shared/kernel/text";
import type { DaemonPorts, WaitingRun } from "../daemon-ports";
import type { DaemonConfig } from "../domain/daemon-config";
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
  await appendDaemonEvent(ports, "daemon.reap", at, data);
  await ports.durability.queue.complete(dispatch.fence, "succeeded");
}

type WaitingAt = Pick<WaitingRun, "stage" | "worktree">;

/**
 * The pipeline stopped for a person. That is neither a success nor a failure: the issue leaves the
 * queue without `pipeline/complete`, and the worktree stays, because `pipeline resume` needs it.
 */
export async function leaveWaiting(
  ports: DaemonPorts,
  config: DaemonConfig,
  dispatch: DispatchRef,
  waiting: WaitingAt,
  durSec: number,
  noGithub: boolean,
): Promise<void> {
  if (!noGithub) {
    await ports.githubWriter.updateIssueLabels(
      dispatch.fence,
      dispatchKey("daemon-waiting-labels", dispatch),
      dispatch.issue,
      { remove: ["in-progress", config.watchLabel], add: [] },
    );
    await ports.githubWriter.commentOnIssue(
      dispatch.fence,
      dispatchKey("daemon-waiting-comment", dispatch),
      dispatch.issue,
      waitingComment(dispatch.issue, waiting, config.watchLabel, ports.repo),
    );
  }
  const at = new Date(ports.now()).toISOString();
  const data = {
    issue: dispatch.issue,
    result: "waiting",
    stage: waiting.stage,
    duration_s: durSec,
    duration: formatDuration(durSec),
  };
  await ports.durability.journal.append(dispatch.fence, { type: "daemon.reap", at, data });
  await appendDaemonEvent(ports, "daemon.reap", at, data);
  await ports.durability.queue.complete(dispatch.fence, "succeeded");
}

function waitingComment(
  issue: number,
  waiting: WaitingAt,
  watchLabel: string,
  repo?: string,
): string {
  const { stage, worktree } = waiting;
  const folder = worktree.split("/").at(-1);
  const answer = (what: string) =>
    `shipwright pipeline ${what} --issue ${repo ? issueName({ issue, repo }) : issue}`;
  return [
    `The pipeline for issue #${issue} is waiting for a person to approve its \`${stage}\` stage.`,
    ...(stage === "merge" ? ["A comment on the pull request says why."] : []),
    "",
    `${stage === "merge" ? "To go on, merge the pull request, or" : "To go on,"} press Approve on the dashboard, or run this on the machine of the daemon:`,
    "",
    "```",
    answer(`approve ${stage}`),
    "```",
    "",
    `To ask for a change instead: \`${answer("message")} "what to change"\`. To stop the run: \`${answer("reject")} "why"\`.`,
    "",
    `The daemon then goes on by itself. When it is not running, also run \`shipwright pipeline resume\` in the \`${folder}\` folder of its worktrees.`,
    "",
    `To start over instead, add the \`${watchLabel}\` label.`,
  ].join("\n");
}

/**
 * What became of the pipeline that an earlier daemon started for this issue. A daemon that died
 * leaves its lease to expire, and a second pipeline would work in the same worktree. A process id
 * is only trusted up to `health.hardLimitS`, because the system reuses them. A process of another
 * machine can't be asked, so it counts as alive until then, and so does one when the journal can't
 * be read: waiting costs time, a second pipeline costs the work.
 */
async function orphanOf(ports: DaemonPorts, config: DaemonConfig, issue: number) {
  const journal = await ports.durability.journal.read(issueRunId(issue));
  if (!journal.ok) return { alive: true, ageMs: 0 };
  const last = journal.value
    .filter((e) => e.type === "daemon.spawn" || e.type === "daemon.reap")
    .at(-1);
  if (last?.type !== "daemon.spawn" || typeof last.data.pid !== "number") return null;
  const ageMs = ports.now() - Date.parse(last.at);
  const elsewhere = (last.data.machine ?? "") !== ports.machine;
  const alive =
    ageMs < config.health.hardLimitS * 1000 &&
    (elsewhere || (await ports.runtime.isPidAlive(last.data.pid)));
  return { alive, ageMs };
}

/**
 * Settles a claimed issue whose pipeline outlived its daemon, and says whether there is nothing
 * to start: the pipeline still runs, or it closed the issue or stopped for a person, and only the
 * daemon's part is left.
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
  const durSec = Math.floor(orphan.ageMs / 1000);
  const closed = noGithub ? null : await ports.issues.isIssueClosed(dispatch.issue);
  if (closed?.ok && closed.value) {
    await ports.workers.cleanupIssue(dispatch.issue);
    await finishIssue(ports, config, dispatch, durSec, noGithub);
    return true;
  }
  const waiting = await ports.workers.waitingRun(dispatch.issue);
  if (!waiting) return false;
  await leaveWaiting(ports, config, dispatch, waiting, durSec, noGithub);
  return true;
}
