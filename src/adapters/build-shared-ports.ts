/** Shared lazy port builders wired by src/main.ts (keeps main.ts concise under F7). */
import { join } from "node:path";
import type { LedgerScope } from "../contexts/observability";
import type { SafetyPorts } from "../contexts/orchestration";
import type { AcceptancePorts } from "../contexts/planning";
import type { EnvPorts } from "../contexts/platform";
import type { Durability } from "../shared/kernel/durability";
import { HttpA2APort } from "./a2a/http-a2a-port";
import { buildLoopPorts, buildPipelinePorts } from "./delivery/build-delivery-runtime";
import { commandAgent } from "./delivery/command-agent";
import { CryptoTrustPort } from "./delivery/crypto-trust-port";
import { buildPipelinePlace } from "./delivery/pipeline-place";
import { buildEnvPorts as buildEnvAdapters } from "./env/build-env-ports";
import { buildFactPorts } from "./env/repo-facts";
import { GitAcceptanceWorkspace } from "./git/git-acceptance-workspace";
import { GitAgentWorktree } from "./git/git-agent-worktree";
import { GitRepoDocs } from "./git/git-repo-docs";
import { GitRepoHistory } from "./git/git-repo-history";
import { GhBacklogPort } from "./github/gh-backlog-port";
import { GhGithubWriter } from "./github/gh-github-writer";
import { buildPrLifecyclePort } from "./github/gh-pr-lifecycle-port";
import { GhReviewCorrections } from "./github/gh-review-corrections";
import { GhSplitPort } from "./github/gh-split-port";
import { NodeGithubApp } from "./github/node-github-app";
import { buildConnectPort } from "./integrations/fs-connect-port";
import { RetroHistoryStore } from "./learning/retro-history-store";
import { ArchiveRunLedger } from "./observability/archive-run-ledger";
import { buildObservabilityPorts } from "./observability/build-observability-ports";
import { buildDaemonPorts } from "./orchestration/build-daemon-ports";
import { buildFixPort } from "./orchestration/fs-fix-port";
import { buildSupervisorPort } from "./orchestration/os-supervisor-port";
import { buildRemotePort } from "./orchestration/ssh-remote-port";
import { buildFleetPort } from "./orchestration/tmux-fleet-port";
import { resolvePaths } from "./paths";
import { buildRunDatabase } from "./platform/build-run-database";
import { FsCleanupPort } from "./platform/fs-cleanup-port";
import { FsDoctorPort } from "./platform/fs-doctor-port";
import { FsHygienePort } from "./platform/fs-hygiene-port";
import { BunProcessRunner } from "./process/bun-process-runner";
import { processStdio } from "./process/stdio-lines";
import { TestGateExecutor } from "./process/test-gate-executor";
import { buildProofPorts } from "./proof/build-proof-ports";
import { FetchBrowserHttpProbe } from "./quality/fetch-http-probe";
import { FsMutationPort } from "./quality/fs-mutation-port";
import { FsRedteamPort } from "./quality/fs-redteam-port";
import { FsRegressionPort } from "./quality/fs-regression-port";
import { GhReviewRerunPort } from "./quality/gh-review-rerun-port";
import { buildRoutingPorts } from "./state/build-durable-ports";
import { DurabilityCostStore } from "./state/durability-cost-store";
import { DurabilityDecomposePort } from "./state/durability-decompose-port";
import { DurabilityMemoryCliStore } from "./state/durability-memory-cli-store";
import { FsWorkspaceStore } from "./state/fs-workspace-store";
import { NodeArtifactStore } from "./state/node-artifact-store";
import { NodeFileReader } from "./state/node-file-reader";
import { RunHistoryReader } from "./state/run-history-reader";

const REPO_ROOT = join(import.meta.dir, "..", "..");
const TEST_GATE_SCRIPT = join(REPO_ROOT, "scripts", "lib", "test-gate-exec.sh");
const fileReader = new NodeFileReader();
const files = () => fileReader;

function once<T>(make: () => T): () => T {
  let value: T | undefined;
  return () => {
    value ??= make();
    return value;
  };
}

const repoDocs = once(() => new GitRepoDocs(new BunProcessRunner(), fileReader));
const repoHistory = once(() => new GitRepoHistory(new BunProcessRunner()));
const reviewCorrections = once(() => new GhReviewCorrections(new BunProcessRunner()));
const stdio = once(processStdio);

function acceptance(root: string = process.cwd()): AcceptancePorts {
  const runner = new BunProcessRunner({ reapGroup: true });
  return {
    ws: new GitAcceptanceWorkspace(runner, root),
    exec: new TestGateExecutor(runner, TEST_GATE_SCRIPT, root),
    artifacts: new NodeArtifactStore(),
  };
}

function buildMemoryPort(
  env: Readonly<Record<string, string | undefined>>,
  durability: () => Durability,
): DurabilityMemoryCliStore {
  const runner = new BunProcessRunner();
  return new DurabilityMemoryCliStore(
    durability(),
    runner,
    () => process.cwd(),
    resolvePaths(env).home,
    commandAgent(env, runner, durability(), "memory"),
  );
}

function buildBacklogPort(
  env: Readonly<Record<string, string | undefined>>,
  durability: () => Durability,
): GhBacklogPort {
  const runner = new BunProcessRunner();
  const dur = durability();
  return new GhBacklogPort(runner, dur, env);
}

function buildSplitPort(
  env: Readonly<Record<string, string | undefined>>,
  durability: Durability,
  safety: () => SafetyPorts,
): GhSplitPort {
  const runner = new BunProcessRunner();
  return new GhSplitPort({
    runner,
    durability,
    writer: new GhGithubWriter(runner, durability.sideEffects, env),
    safety,
    events: () => RunHistoryReader.fromEnv(env).events(),
    botLogin: env.SHIPWRIGHT_BOT_LOGIN,
  });
}

export function buildEnvPorts(
  env: Readonly<Record<string, string | undefined>>,
  durability: () => Durability,
): EnvPorts {
  return buildEnvAdapters(env, REPO_ROOT, durability);
}

function buildWaveBPorts(
  env: Readonly<Record<string, string | undefined>>,
  durability: () => Durability,
  safety: () => SafetyPorts,
) {
  return {
    split: once(() => buildSplitPort(env, durability(), safety)),
    supervisor: once(() =>
      buildSupervisorPort(env, durability(), new BunProcessRunner(), REPO_ROOT),
    ),
    connect: once(() => buildConnectPort(env, durability(), new BunProcessRunner(), REPO_ROOT)),
    remote: once(() => buildRemotePort(env, durability(), new BunProcessRunner(), REPO_ROOT)),
    fix: once(() => buildFixPort(env, durability(), new BunProcessRunner(), REPO_ROOT)),
    fleet: once(() =>
      buildFleetPort(env, durability(), new BunProcessRunner(), () => process.cwd(), REPO_ROOT),
    ),
    doctor: once(() => new FsDoctorPort(env, durability())),
    mutation: once(() => new FsMutationPort(() => process.cwd(), durability())),
  };
}

function buildWaveCPorts(
  env: Readonly<Record<string, string | undefined>>,
  durability: () => Durability,
) {
  return {
    cleanup: once(() => new FsCleanupPort(new BunProcessRunner(), env, () => process.cwd())),
    reviewRerun: once(
      () => new GhReviewRerunPort(new BunProcessRunner(), durability(), env, () => process.cwd()),
    ),
    regression: once(
      () => new FsRegressionPort(new BunProcessRunner(), durability(), env, () => process.cwd()),
    ),
    trust: once(
      () => new CryptoTrustPort(new BunProcessRunner(), durability(), env, () => process.cwd()),
    ),
    githubApp: once(() => new NodeGithubApp()),
    redteam: once(
      () => new FsRedteamPort(new BunProcessRunner(), durability(), env, () => process.cwd()),
    ),
    retro: once(() => new RetroHistoryStore(env, new BunProcessRunner(), process.cwd())),
    hygiene: once(() => new FsHygienePort(new BunProcessRunner(), () => process.cwd())),
    a2a: once(() => new HttpA2APort({ token: env.SHIPWRIGHT_A2A_TOKEN })),
    browserProbe: once(() => new FetchBrowserHttpProbe()),
    ledger: buildLedgerFactory(env),
  };
}

function buildLedgerFactory(env: Readonly<Record<string, string | undefined>>) {
  return (opts?: {
    readonly dir?: string;
    readonly scope?: LedgerScope;
    readonly requireSentinel?: boolean;
  }) => {
    const rootDir = opts?.dir ?? join(resolvePaths(env).stateDir, "ledger");
    const adapter = new ArchiveRunLedger({
      rootDir,
      scope: opts?.scope ?? (env.GITHUB_ACTIONS ? "shared" : "local"),
      requireRestoreSentinel: opts?.requireSentinel ?? false,
    });
    return { ledger: adapter, index: adapter, now: () => Date.now() };
  };
}

/** Cost store that also reads run history (for the `cost show` learning section) from `env`. */
function buildCostStore(
  env: Readonly<Record<string, string | undefined>>,
  durability: Durability,
): DurabilityCostStore {
  const home = resolvePaths(env).home;
  return new DurabilityCostStore(durability, home, () => new Date(), RunHistoryReader.fromEnv(env));
}

/** What a run of `shipwright pipeline` uses. Its ports look for the folder it is in when it begins. */
const pipelineRunPorts = (
  env: Readonly<Record<string, string | undefined>>,
  durability: () => Durability,
) => ({
  pipeline: once(() => buildPipelinePorts(env, durability(), () => process.cwd(), REPO_ROOT)),
  pipelinePlace: once(() => buildPipelinePlace(env, REPO_ROOT, durability)),
});

const daemonOf =
  (
    env: Readonly<Record<string, string | undefined>>,
    durability: () => Durability,
    safety: () => SafetyPorts,
  ) =>
  (repo?: string) =>
    buildDaemonPorts(env, process.cwd(), REPO_ROOT, durability(), safety(), repo);

export function buildSharedPorts(
  env: Readonly<Record<string, string | undefined>>,
  durability: () => Durability,
  safety: () => SafetyPorts,
) {
  const workspace = once(() => new FsWorkspaceStore(new BunProcessRunner(), env, process.cwd()));
  const waveC = buildWaveCPorts(env, durability);
  return {
    files,
    repoDocs,
    repoHistory,
    reviewCorrections,
    stdio,
    acceptance,
    routing: once(() => buildRoutingPorts(env, durability())),
    cost: once(() => buildCostStore(env, durability())),
    environments: once(() => buildEnvPorts(env, durability)),
    facts: once(() => buildFactPorts(env, REPO_ROOT, durability)),
    proof: (outDir: string | null) =>
      buildProofPorts(env, process.cwd(), REPO_ROOT, outDir, durability()),
    worktree: once(() => new GitAgentWorktree(new BunProcessRunner(), process.cwd())),
    observability: once(() => buildObservabilityPorts(env, REPO_ROOT)),
    daemon: daemonOf(env, durability, safety),
    loop: once(() => buildLoopPorts(env, durability(), () => process.cwd())),
    ...pipelineRunPorts(env, durability),
    decompose: once(() => new DurabilityDecomposePort(durability(), new BunProcessRunner(), env)),
    memory: once(() => buildMemoryPort(env, durability)),
    backlog: once(() => buildBacklogPort(env, durability)),
    pr: once(() => buildPrLifecyclePort(env, durability(), () => process.cwd())),
    ...buildWaveBPorts(env, durability, safety),
    ...waveC,
    workspace,
    runDatabase: once(() => buildRunDatabase(env)),
  };
}
