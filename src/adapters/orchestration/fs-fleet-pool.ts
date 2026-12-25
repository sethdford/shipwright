import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  FLEET_STATE_FILE,
  type FleetPool,
  type PoolDemand,
  parseFleetState,
  type WorkerPool,
} from "../../contexts/orchestration";
import type { RunHistoryReader } from "../state/run-history-reader";

/** The fleet that `repo` belongs to, from what `fleet start` wrote and what all daemons did. */
export class FsFleetPool implements FleetPool {
  constructor(
    private readonly home: string,
    private readonly repo: string,
    private readonly history: RunHistoryReader,
  ) {}

  private fleet(): { readonly repos: readonly string[]; readonly pool: WorkerPool | null } {
    const file = join(this.home, ".shipwright", FLEET_STATE_FILE);
    const state =
      this.repo && existsSync(file) ? parseFleetState(readFileSync(file, "utf8")) : null;
    const repos = Object.values(state?.repos ?? {}).flatMap(({ repo }) => repo ?? []);
    return { repos, pool: (repos.includes(this.repo) && state?.worker_pool) || null };
  }

  async settings(): Promise<WorkerPool | null> {
    return this.fleet().pool;
  }

  async demand(): Promise<readonly PoolDemand[]> {
    return Promise.all(
      this.fleet().repos.map(async (repo) => {
        const { active } = await this.history.daemon(repo);
        const queued = await this.history.queuedIssues(repo);
        return { repo, active: active.length, queued: queued.length };
      }),
    );
  }
}
