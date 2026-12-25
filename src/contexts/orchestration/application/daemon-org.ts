/** One daemon for the repositories of an organization, with one limit for all of them (ADR-0080). */
import type { DaemonPorts } from "../daemon-ports";
import type { DaemonConfig } from "../domain/daemon-config";
import { isRateLimited, nextRateLimitState } from "../domain/daemon-health";
import { cleanupWorkers } from "./daemon-cycle";
import { appendDaemonEvent } from "./daemon-journal";
import { type DaemonWork, type LoopOptions, workerIdOf } from "./daemon-loop";
import { reapAndHeartbeatActive } from "./daemon-reaper";
import { rescale } from "./daemon-scale";
import { upkeep } from "./daemon-upkeep";
import { usageLimitAllowsDispatch } from "./daemon-usage-limit";
import { queueApprovedRuns } from "./daemon-waiting";
import {
  claimAndDispatchOne,
  createWorkerLoopState,
  pollAndEnqueueIssues,
  type WorkerLoopState,
} from "./daemon-worker";

/** After a repository could not be cloned, the next try waits this long. */
const TRY_AGAIN_MS = 10 * 60_000;

/** The daemon's work in one repository. */
interface Member {
  readonly repo: string;
  readonly ports: DaemonPorts;
  readonly config: DaemonConfig;
  readonly state: WorkerLoopState;
  readonly opts: LoopOptions;
  /** Jobs that ended in this look. */
  reaped: number;
}

/** `repo_filter` is about the whole name of a repository, without its owner. */
function filterOf({ repoFilter }: DaemonConfig): RegExp | null {
  try {
    return new RegExp(repoFilter ? `^(?:${repoFilter})$` : "", "i");
  } catch {
    return null;
  }
}

/** Why the settings name no organization to work for. */
export function orgProblem(
  { repo }: DaemonPorts,
  config: DaemonConfig,
  { noGithub }: LoopOptions,
): string | null {
  if (!/^\w[\w-]*$/.test(config.org)) return 'watch_mode "org" needs the name of one in "org"';
  if (!filterOf(config)) return `repo_filter is no regular expression: ${config.repoFilter}`;
  if (repo) return "--repo is for one repository; the settings name an organization";
  return noGithub ? "An organization's repositories can only be found on GitHub" : null;
}

class OrgWork implements DaemonWork {
  private readonly members: Member[] = [];
  private readonly failedAt = new Map<string, number>();
  /** What holds for the whole daemon: its limit, its pauses and its failures in a row. */
  private readonly whole: WorkerLoopState;
  private readonly filter: RegExp;
  private looked = false;

  constructor(
    private readonly ports: DaemonPorts,
    private readonly settings: DaemonConfig,
    private readonly opts: LoopOptions,
  ) {
    this.whole = createWorkerLoopState(settings.maxParallel);
    this.filter = filterOf(settings) ?? /^/;
  }

  config(): DaemonConfig {
    return this.settings;
  }

  active(): number {
    return this.members.reduce((sum, { state }) => sum + state.active.size, 0);
  }

  private async open(repo: string): Promise<void> {
    if (this.ports.now() - (this.failedAt.get(repo) ?? -Infinity) < TRY_AGAIN_MS) return;
    const opened = await this.ports.org.open(repo);
    if (!opened.ok) {
      this.failedAt.set(repo, this.ports.now());
      const at = new Date(this.ports.now()).toISOString();
      const reason = opened.error.message;
      await appendDaemonEvent(this.ports, "daemon.repo_failed", at, { repo, reason });
      this.opts.onLog?.(`${repo}: could not get its code: ${reason}`);
      return;
    }
    const { ports, baseBranch } = opened.value;
    this.members.push({
      ...{ repo, ports, reaped: 0 },
      config: { ...this.settings, baseBranch },
      state: createWorkerLoopState(this.settings.maxParallel),
      opts: { ...this.opts, onLog: (line) => this.opts.onLog?.(`${repo}: ${line}`) },
    });
    this.opts.onLog?.(`${repo}: at work, from ${baseBranch}`);
  }

  /** The repositories with issues for the daemon. Null while GitHub does not answer. */
  private async withWork(): Promise<ReadonlySet<string> | null> {
    const nowSec = Math.floor(this.ports.now() / 1000);
    if (isRateLimited(this.whole.rateLimit, nowSec)) return null;
    const { org, watchLabel } = this.settings;
    const found = await this.ports.org.withWork(org, watchLabel);
    this.whole.rateLimit = nextRateLimitState(this.whole.rateLimit, found.ok, nowSec);
    return found.ok ? new Set(found.value.filter((repo) => this.isOurs(repo))) : null;
  }

  private isOurs(repo: string): boolean {
    return this.filter.test(repo.slice(repo.indexOf("/") + 1));
  }

  /** At its start a daemon also returns to where an earlier one worked: runs may wait there. */
  private async join(found: ReadonlySet<string>): Promise<void> {
    const before = this.looked ? [] : await this.ports.org.cloned(this.settings.org);
    this.looked = true;
    const known = new Set(this.members.map(({ repo }) => repo));
    const all = new Set([...found, ...before.filter((repo) => this.isOurs(repo))]);
    for (const repo of all) if (!known.has(repo)) await this.open(repo);
  }

  /** Runs `act` for each repository; what it learns about the whole daemon counts for all. */
  private async each(act: (m: Member) => Promise<void>): Promise<void> {
    for (const m of this.members) await this.with(m, () => act(m));
  }

  private async with<T>({ state }: Member, act: () => Promise<T>): Promise<T> {
    const { whole } = this;
    state.usageLimit = whole.usageLimit;
    state.consecutiveFailures = whole.consecutiveFailures;
    const done = await act();
    whole.usageLimit = state.usageLimit;
    whole.consecutiveFailures = state.consecutiveFailures;
    return done;
  }

  async reap(): Promise<number> {
    let reaped = 0;
    await this.each(async (m) => {
      m.reaped = await reapAndHeartbeatActive(m.ports, m.config, m.state, m.opts);
      reaped += m.reaped;
    });
    return reaped;
  }

  async cycle(): Promise<number> {
    const reaped = await this.reap();
    await rescale(this.ports, this.settings, this.whole, this.active());
    const found = await this.withWork();
    await this.join(found ?? new Set());
    // The daemon's own folder may be no repository; each repository's pause label is a gate of it.
    const say = { ...this.opts, noGithub: true };
    const goesOn = await usageLimitAllowsDispatch(this.ports, this.settings, this.whole, say);
    if (goesOn && this.whole.retriage) for (const { state } of this.members) state.retriage = true;
    this.whole.retriage = false;
    await this.each(async (m) => {
      await queueApprovedRuns(m.ports, false);
      if (found?.has(m.repo)) await pollAndEnqueueIssues(m.ports, m.config, m.state, m.opts);
    });
    const { effectiveParallel } = this.whole;
    await appendDaemonEvent(this.ports, "daemon.poll", new Date(this.ports.now()).toISOString(), {
      ...{ active: this.active(), effective_parallel: effectiveParallel },
      repos: this.members.length,
    });
    if (this.settings.priorityLane) {
      await this.fill(effectiveParallel + this.settings.priorityLaneMax, true);
    }
    await this.fill(effectiveParallel, false);
    return reaped;
  }

  /**
   * Starts work until `most` jobs run, one repository after the other, so that one with many
   * issues does not keep the rest waiting. Only a repository with a queue is asked: each look at
   * its gates costs several questions to GitHub.
   */
  private async fill(most: number, priorityOnly: boolean): Promise<void> {
    let round: Member[] = [];
    for (const m of this.members) if ((await m.ports.obs.queuedIssues()).length > 0) round.push(m);
    while (round.length > 0) {
      const started: Member[] = [];
      for (const m of round) if (await this.startOne(m, most, priorityOnly)) started.push(m);
      round = started;
    }
  }

  private async startOne(m: Member, most: number, priorityOnly: boolean): Promise<boolean> {
    const free = most - this.active();
    if (free <= 0 || this.isFull(m)) return false;
    m.state.effectiveParallel = m.state.active.size + free;
    const opts = { ...m.opts, workerId: workerIdOf(this.ports), priorityOnly };
    const config = m.state.tuned ?? m.config;
    const started = await this.with(m, () => claimAndDispatchOne(m.ports, config, m.state, opts));
    this.takeTurn(m);
    return started;
  }

  /** A daemon that tunes itself gives a repository whose runs mostly fail fewer jobs. */
  private isFull({ state }: Member): boolean {
    const own = this.settings.autoScale ? undefined : state.tuned?.maxParallel;
    return own !== undefined && state.active.size >= own;
  }

  /** The next look begins with the repository whose last turn is the longest ago. */
  private takeTurn(m: Member): void {
    this.members.splice(this.members.indexOf(m), 1);
    this.members.push(m);
  }

  async upkeep(): Promise<void> {
    for (const m of this.members) await upkeep(m.ports, m.config, m.state, m.reaped, m.opts);
  }

  async close(): Promise<void> {
    for (const { ports, state } of this.members) await cleanupWorkers(ports, state, false);
  }
}

export const workOfOrg = (
  ports: DaemonPorts,
  config: DaemonConfig,
  opts: LoopOptions,
): DaemonWork => new OrgWork(ports, config, opts);
