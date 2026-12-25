import type {
  DaemonGithubWriter,
  IssueLabelUpdate,
  NewPatrolIssue,
} from "../contexts/integrations";
import {
  type DaemonConfigStore,
  type DaemonEvent,
  type DaemonIssue,
  type DaemonIssueSource,
  type DaemonObservabilityReader,
  type DaemonPorts,
  type DaemonRuntimePort,
  type DaemonWorkerPort,
  type FleetPool,
  type JobPollResult,
  type LegacyDaemonState,
  type OrgRepos,
  type PreflightReport,
  type RecurringFailureEntry,
  readDaemonJournalEvents,
  type SpawnedJob,
  type SpawnPipelineSpec,
  type WaitingRun,
} from "../contexts/orchestration";
import type { Durability, FenceToken, IdempotencyKey } from "../shared/kernel/durability";
import type { AdapterError } from "../shared/kernel/ports";
import { err, ok, type Result } from "../shared/kernel/result";
import { fakeSafetyPorts, NOW } from "./fake-safety-ports";
import { createInMemoryDurability } from "./in-memory-durability";

export interface RecordedDaemonWrite {
  readonly op: string;
  readonly fence: FenceToken;
  readonly key: IdempotencyKey;
  readonly issue?: number;
  readonly detail?: unknown;
}

export class RecordingDaemonGithubWriter implements DaemonGithubWriter {
  readonly writes: RecordedDaemonWrite[] = [];
  nextPatrolIssue = 700;

  async updateIssueLabels(
    fence: FenceToken,
    key: IdempotencyKey,
    issue: number,
    labels: IssueLabelUpdate,
  ) {
    this.writes.push({ op: "labels", fence, key, issue, detail: labels });
    return ok("done" as const);
  }
  async commentOnIssue(fence: FenceToken, key: IdempotencyKey, issue: number, body: string) {
    this.writes.push({ op: "comment", fence, key, issue, detail: body });
    return ok("done" as const);
  }
  async closeIssue(fence: FenceToken, key: IdempotencyKey, issue: number, comment?: string) {
    this.writes.push({ op: "closeIssue", fence, key, issue, detail: comment });
    return ok("done" as const);
  }
  async closePullRequest(
    fence: FenceToken,
    key: IdempotencyKey,
    pr: number,
    deleteBranch: boolean,
  ) {
    this.writes.push({ op: "closePr", fence, key, issue: pr, detail: deleteBranch });
    return ok("done" as const);
  }
  async createPatrolIssue(fence: FenceToken, key: IdempotencyKey, issue: NewPatrolIssue) {
    this.writes.push({ op: "createPatrol", fence, key, detail: issue });
    return ok({ issue: this.nextPatrolIssue++, action: "created" as const });
  }
}

export interface FakeDaemonControls {
  readonly durability: Durability;
  readonly githubWriter: RecordingDaemonGithubWriter;
  readonly spawned: SpawnPipelineSpec[];
  org: OrgRepos;
  pool: FleetPool;
  readonly cleanedWorktrees: string[];
  readonly lifeMarks: Map<number, string>;
  readonly killedTmux: string[];
  readonly detachedArgs: (readonly string[])[];
  pid: number | null;
  pidAlive: boolean;
  shutdownFlag: boolean;
  openIssues: DaemonIssue[];
  closedIssues: Set<number>;
  /** What GitHub shows of the issues that a patrol filed. */
  issuesNow: Map<number, { title: string; closedAt: string | null }>;
  /** Issues that lost the watch label. */
  unlabeled: Set<number>;
  mergedPrs: Set<number>;
  pollResults: Map<number, JobPollResult>;
  waitingRuns: Map<number, WaitingRun>;
  legacyEvents: DaemonEvent[] | null;
  legacyState: LegacyDaemonState | null;
  queued: readonly number[];
  logLines: string[] | null;
  scripts: string[];
  recurringFailures: RecurringFailureEntry[];
  nowMs: number;
}

function makeFakeConfigStore(rawConfig: unknown | null): DaemonConfigStore {
  let stored: string | null = null;
  return {
    readConfig: async () => ok(rawConfig),
    writeDefaultConfig: async (_path, content) => {
      if (stored !== null) return ok("exists");
      stored = content;
      return ok("created");
    },
  };
}

const DEFAULT_PREFLIGHT: PreflightReport = {
  required: [
    { tool: "git", ok: true },
    { tool: "jq", ok: true },
    { tool: "gh", ok: true },
    { tool: "claude", ok: true },
  ],
  optional: [{ tool: "tmux", ok: true }],
  insideGitRepo: true,
  baseBranchExists: true,
  ghAuthenticated: true,
};

const DEFAULT_RESOURCES = { cpuCores: 4, loadAvg1m: 0.5, availMemGb: 8 };

function makeFakeRuntime(c: FakeDaemonControls): DaemonRuntimePort {
  return {
    currentPid: () => 4242,
    readPid: async () => c.pid,
    writePid: async (p) => {
      c.pid = p;
      c.pidAlive = true;
      return ok(undefined);
    },
    removePid: async () => {
      c.pid = null;
      c.pidAlive = false;
    },
    isPidAlive: async () => c.pidAlive,
    acquireStartLock: async () => ok(() => {}),
    hasShutdownFlag: async () => c.shutdownFlag,
    touchShutdownFlag: async () => {
      c.shutdownFlag = true;
      c.pidAlive = false;
    },
    removeShutdownFlag: async () => {
      c.shutdownFlag = false;
    },
    signalProcessTree: async () => {
      c.pidAlive = false;
    },
    sleep: async () => {},
    preflight: async () => DEFAULT_PREFLIGHT,
    checkAuth: async () => ({ ghOk: true, claudeOk: true }),
    launchDetachedTmux: async (_s, args) => {
      c.detachedArgs.push(args);
      Object.assign(c, { pid: 9001, pidAlive: true });
      return ok(undefined);
    },
    killTmuxSession: async (s) => {
      c.killedTmux.push(s);
    },
    systemResources: async () => DEFAULT_RESOURCES,
  };
}

function makeFakeWorkers(c: FakeDaemonControls): DaemonWorkerPort {
  return {
    spawnPipeline: async (spec): Promise<Result<SpawnedJob, AdapterError>> => {
      c.spawned.push(spec);
      return ok({
        issue: spec.issue,
        title: spec.title,
        pid: 9000 + spec.issue,
        worktree: `/tmp/wt-${spec.issue}`,
        branch: `daemon/issue-${spec.issue}`,
        startedAt: new Date(c.nowMs).toISOString(),
        startedEpochSec: Math.floor(c.nowMs / 1000),
      });
    },
    pollJob: async (job) => c.pollResults.get(job.issue) ?? { state: "running" },
    lifeMark: async (job) => c.lifeMarks.get(job.issue) ?? null,
    killJob: async () => {},
    waitingRun: async (issue) => c.waitingRuns.get(issue) ?? null,
    waitingRuns: async () => [...c.waitingRuns.values()],
    cleanupWorktree: async (wt) => {
      c.cleanedWorktrees.push(wt);
    },
    cleanupIssue: async (issue) => {
      c.cleanedWorktrees.push(`/tmp/wt-${issue}`);
    },
  };
}

function makeFakeObs(c: FakeDaemonControls): DaemonObservabilityReader {
  return {
    events: async () => {
      const journal = await readDaemonJournalEvents(c.durability);
      return journal.ok ? ok([...(c.legacyEvents ?? []), ...journal.value]) : journal;
    },
    readLegacyState: async () => c.legacyState,
    queuedIssues: async () => c.queued,
    readLogTail: async () => c.logLines,
    readQualityMemory: async () => null,
    readTemplateWeights: async () => null,
    readScriptNames: async () => c.scripts,
    readRecurringFailures: async () => c.recurringFailures,
  };
}

function makeInitialControls(
  durability: Durability,
  githubWriter: RecordingDaemonGithubWriter,
): FakeDaemonControls {
  return {
    durability,
    githubWriter,
    spawned: [],
    org: {
      withWork: async () => ok([]),
      cloned: async () => [],
      open: async (repo) => err({ kind: "failed", message: `no repository ${repo}` }),
    },
    pool: { settings: async () => null, demand: async () => [] },
    cleanedWorktrees: [],
    lifeMarks: new Map(),
    killedTmux: [],
    detachedArgs: [],
    pid: null,
    pidAlive: false,
    shutdownFlag: false,
    openIssues: [],
    closedIssues: new Set(),
    issuesNow: new Map(),
    unlabeled: new Set(),
    mergedPrs: new Set(),
    pollResults: new Map(),
    waitingRuns: new Map(),
    legacyEvents: null,
    legacyState: null,
    queued: [],
    logLines: null,
    scripts: [],
    recurringFailures: [],
    nowMs: NOW,
  };
}

const makeFakeIssues = (controls: FakeDaemonControls): DaemonIssueSource => ({
  listOpenIssues: async () => ok(controls.openIssues),
  isIssueClosed: async (n) => ok(controls.closedIssues.has(n)),
  issueNow: async (n) => ok(controls.issuesNow.get(n) ?? { title: "", closedAt: null }),
  isIssueWanted: async (n) => ok(!controls.closedIssues.has(n) && !controls.unlabeled.has(n)),
  isPrMerged: async (n) => ok(controls.mergedPrs.has(n)),
  findDraftPrForIssue: async () => ok(null),
});

export function createFakeDaemonPorts(
  opts: {
    readonly durability?: Durability;
    readonly rawConfig?: unknown | null;
    readonly testMode?: boolean;
    readonly machine?: string;
    readonly safety?: DaemonPorts["safety"];
  } = {},
): { readonly ports: DaemonPorts; readonly controls: FakeDaemonControls } {
  const durability = opts.durability ?? createInMemoryDurability(() => NOW);
  const githubWriter = new RecordingDaemonGithubWriter();
  const controls = makeInitialControls(durability, githubWriter);
  const ports: DaemonPorts = {
    durability,
    safety: opts.safety ?? fakeSafetyPorts(),
    githubWriter,
    configStore: makeFakeConfigStore(opts.rawConfig ?? null),
    runtime: makeFakeRuntime(controls),
    issues: makeFakeIssues(controls),
    workers: makeFakeWorkers(controls),
    obs: makeFakeObs(controls),
    org: {
      withWork: (org, label) => controls.org.withWork(org, label),
      cloned: (org) => controls.org.cloned(org),
      open: (repo) => controls.org.open(repo),
    },
    pool: { settings: () => controls.pool.settings(), demand: () => controls.pool.demand() },
    now: () => controls.nowMs,
    testMode: opts.testMode ?? false,
    machine: opts.machine ?? "",
  };
  return { ports, controls };
}
