import type { Lease } from "../../../shared/kernel/durability";
import type { DaemonPorts } from "../daemon-ports";
import type { DaemonConfig } from "../domain/daemon-config";
import { sortByPriority } from "../domain/daemon-triage";
import { appendDaemonEvent, DAEMON_ISSUE_POOL } from "./daemon-journal";

/** More ready items than this is not a queue the daemon built; leave the rest where they are. */
const MAX_RETRIAGE = 500;

/** Issue number to its place in a fresh priority triage, best first. */
async function freshRanks(
  ports: DaemonPorts,
  config: DaemonConfig,
  noGithub: boolean,
): Promise<ReadonlyMap<number, number>> {
  if (noGithub) return new Map();
  const listed = await ports.issues.listOpenIssues(config.watchLabel, config.issueLimit);
  if (!listed.ok) return new Map();
  const sorted = sortByPriority(listed.value, config.priorityLabels);
  return new Map(sorted.map((issue, i) => [issue.number, i]));
}

async function drainReady(ports: DaemonPorts, workerId: string, leaseMs: number) {
  const leases: Lease[] = [];
  while (leases.length < MAX_RETRIAGE) {
    const claimed = await ports.durability.queue.claim(DAEMON_ISSUE_POOL, workerId, leaseMs);
    if (!claimed.ok || !claimed.value) break;
    leases.push(claimed.value);
  }
  return leases;
}

const issueOf = (lease: Lease): number =>
  typeof lease.payload.issue === "number" ? lease.payload.issue : -1;
const attemptOf = (lease: Lease): number =>
  typeof lease.payload.retryAttempt === "number" ? lease.payload.retryAttempt : 0;

/**
 * The queue claims oldest first, so after a usage-limit pause the work queued before it would run
 * in the order it came. Re-queue every ready issue in the order a fresh triage gives, as a newly
 * started daemon would pick: the issue that hit the limit is not ahead because it failed first.
 */
export async function retriageReadyIssues(
  ports: DaemonPorts,
  config: DaemonConfig,
  opts: {
    readonly noGithub: boolean;
    readonly workerId: string;
    readonly leaseMs: number;
    readonly active: ReadonlySet<number>;
  },
): Promise<readonly number[]> {
  const ranks = await freshRanks(ports, config, opts.noGithub);
  const drained = await drainReady(ports, opts.workerId, opts.leaseMs);
  // A running job's item is finished, as a claim of it would be; it is not queued a second time.
  const leases = drained.filter((l) => !opts.active.has(issueOf(l)));
  const rank = (l: Lease) => ranks.get(issueOf(l)) ?? Number.MAX_SAFE_INTEGER;
  const ordered = [...leases].sort((a, b) => rank(a) - rank(b));
  for (const lease of drained) await ports.durability.queue.complete(lease.fence, "succeeded");
  for (const lease of ordered) {
    await ports.durability.queue.enqueue({
      pool: DAEMON_ISSUE_POOL,
      runId: lease.runId,
      dedupeKey: `issue:${issueOf(lease)}:attempt:${attemptOf(lease)}`,
      payload: lease.payload,
    });
  }
  const order = ordered.map(issueOf);
  const at = new Date(ports.now()).toISOString();
  await appendDaemonEvent(ports.durability, "daemon.usage_limit_retriaged", at, { order });
  return order;
}

/** The first claim after a usage-limit pause takes the queue in fresh triage order. */
export async function retriageAfterResume(
  ports: DaemonPorts,
  config: DaemonConfig,
  state: { retriage?: boolean; readonly active: ReadonlyMap<number, unknown> },
  opts: { readonly noGithub: boolean; readonly workerId: string; readonly leaseMs: number },
): Promise<void> {
  if (!state.retriage) return;
  state.retriage = false;
  await retriageReadyIssues(ports, config, { ...opts, active: new Set(state.active.keys()) });
}
