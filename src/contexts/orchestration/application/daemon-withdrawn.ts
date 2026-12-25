import type { DaemonPorts } from "../daemon-ports";
import type { DaemonConfig } from "../domain/daemon-config";
import { type DispatchRef, releaseIssue } from "./daemon-escalate";
import { goesOnElsewhere } from "./daemon-waiting";

interface Asker {
  readonly noGithub: boolean;
  readonly onLog?: (line: string) => void;
}

/**
 * True when a person closed the issue or took its label off while it waited for a free worker.
 * When GitHub does not answer, the issue counts as wanted, and the pipeline finds out.
 */
async function isWithdrawn(
  ports: DaemonPorts,
  config: DaemonConfig,
  issue: number,
  { noGithub, onLog }: Asker,
): Promise<boolean> {
  if (noGithub) return false;
  const wanted = await ports.issues.isIssueWanted(issue, config.watchLabel);
  if (!wanted.ok || wanted.value) return false;
  onLog?.(`Issue #${issue} was closed or lost its label while it waited, so it is not started`);
  return true;
}

/** Gives back an item that has become needless while it was queued; says whether it was one. */
export async function settleUnneeded(
  ports: DaemonPorts,
  config: DaemonConfig,
  item: DispatchRef & { readonly resume: boolean },
  asker: Asker,
): Promise<boolean> {
  // An approved run has lost its label already: it is needless once somebody else goes on with it.
  if (item.resume) {
    if (!(await goesOnElsewhere(ports, item.issue))) return false;
    await ports.durability.queue.complete(item.fence, "succeeded");
    return true;
  }
  if (!(await isWithdrawn(ports, config, item.issue, asker))) return false;
  await releaseIssue(ports, item, asker.noGithub);
  return true;
}
