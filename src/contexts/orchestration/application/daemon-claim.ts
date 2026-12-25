import type { Lease } from "../../../shared/kernel/durability";
import type { DaemonPorts } from "../daemon-ports";
import {
  DAEMON_APPROVED_POOL,
  DAEMON_ISSUE_POOL,
  DAEMON_PRIORITY_POOL,
  onMachine,
} from "./daemon-journal";
import type { GatesReport } from "./gates";

export interface ClaimLimits {
  readonly workerId: string;
  readonly maxActive: number;
  readonly leaseMs: number;
}

/**
 * What the gates let start, first choice first. The review limit is about new pull requests, so a
 * run that a person approved goes on although it is reached; every other closed gate stops both.
 */
export function openPools({ allowed, results }: GatesReport, machine: string): readonly string[] {
  const approved = onMachine(DAEMON_APPROVED_POOL, machine);
  if (allowed) return [approved, DAEMON_PRIORITY_POOL, DAEMON_ISSUE_POOL];
  const last = results.at(-1);
  const full = last?.gate === "review_wip" && last.verdict === "blocked";
  return full ? [approved] : [];
}

/** Takes the next item of the first pool that has one. */
export async function claimNext(
  { durability, machine }: DaemonPorts,
  pools: readonly string[],
  { workerId, maxActive, leaseMs }: ClaimLimits,
): Promise<Lease | null> {
  // `max_parallel` is per daemon. A shared pool also counts the work of the other machines, so there
  // only the number of jobs this daemon runs keeps the limit (`runSingleCycle`).
  const limits = machine === "" ? { maxActive } : undefined;
  for (const pool of pools) {
    const claimed = await durability.queue.claim(pool, workerId, leaseMs, limits);
    if (claimed.ok && claimed.value) return claimed.value;
  }
  return null;
}
