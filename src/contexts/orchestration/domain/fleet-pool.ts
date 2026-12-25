/** How the repositories of a fleet share one number of workers (ADR-0081). */

/** What a repository has to do: the jobs that run, and the issues that wait for a worker. */
export interface PoolDemand {
  readonly repo: string;
  readonly active: number;
  readonly queued: number;
}

interface Share extends PoolDemand {
  workers: number;
}

/** What the next worker is worth to a repository: the more it lacks, the more; an idle one waits. */
function need({ active, queued, workers }: Share): number {
  const wanted = active + queued;
  return wanted > workers ? wanted / workers : -workers;
}

/**
 * How many jobs `repo` may run. Every repository gets one worker, and each further one goes to the
 * repository with the most work for each worker it has. Jobs of the others that still run keep
 * their place, so a new share takes effect as they end.
 */
export function poolShare(total: number, demand: readonly PoolDemand[], repo: string): number {
  const shares: Share[] = demand.map((of) => ({ ...of, workers: 1 }));
  const own = shares.find((share) => share.repo === repo);
  if (!own) return 1;
  // With the same work the first one wins, so that all daemons come to the same shares.
  const [first = own] = shares;
  for (let left = total - shares.length; left > 0; left -= 1) {
    const next = shares.reduce((best, share) => (need(share) > need(best) ? share : best), first);
    next.workers += 1;
  }
  const others = shares.reduce((sum, { active }) => sum + active, 0) - own.active;
  return Math.max(1, Math.min(own.workers, total - others));
}
