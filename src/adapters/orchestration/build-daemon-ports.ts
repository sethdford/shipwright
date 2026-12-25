import { hostname } from "node:os";
import { join } from "node:path";
import {
  type DaemonPorts,
  homeScoped,
  repoScoped,
  type SafetyPorts,
} from "../../contexts/orchestration";
import type { Durability } from "../../shared/kernel/durability";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { lessonRepo } from "../delivery/run-lessons";
import { sharesDurability } from "../durability/open-durability";
import { GhGithubWriter } from "../github/gh-github-writer";
import { resolvePaths } from "../paths";
import { BunProcessRunner } from "../process/bun-process-runner";
import { inFolder } from "../process/in-folder";
import { RunHistoryReader } from "../state/run-history-reader";
import { buildSafetyPorts } from "./build-safety-ports";
import { daemonRunDir } from "./daemon-worktree";
import { FetchDaemonNotifier } from "./fetch-daemon-notifier";
import { FsDaemonConfigStore } from "./fs-daemon-config";
import { FsDaemonObservabilityReader } from "./fs-daemon-obs";
import { FsFleetPool } from "./fs-fleet-pool";
import { GhDaemonIssueSource } from "./gh-daemon-issues";
import { GhOrgRepos } from "./gh-org-repos";
import { NodeDaemonRuntime } from "./node-daemon-runtime";
import { ProcessDaemonWorker } from "./process-daemon-worker";

const observer = (
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
  runner: ProcessRunner,
  repo: string,
) => {
  const { home, stateDir } = resolvePaths(env);
  return new FsDaemonObservabilityReader(
    stateDir,
    join(home, ".shipwright"),
    join(cwd, "scripts"),
    RunHistoryReader.fromEnv(env),
    () => lessonRepo(runner, cwd),
    repo,
  );
};

/** The name of the repository in `cwd`, asked for once. */
function homeOf(runner: ProcessRunner, cwd: string): () => Promise<string> {
  let name: Promise<string> | undefined;
  return () => (name ??= lessonRepo(runner, cwd));
}

/** The store as this daemon sees it: under its repository's name, or with where each item is from. */
const storeFor = (durability: Durability, repo: string | undefined, home: () => Promise<string>) =>
  repo ? repoScoped(durability, repo) : homeScoped(durability, home, Date.now);

/** Wires durability, fenced GitHub writer, and local adapters into `DaemonPorts`. */
export function buildDaemonPorts(
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
  repoRoot: string,
  durability: Durability,
  safety: SafetyPorts,
  repo = "",
): DaemonPorts {
  const paths = resolvePaths(env);
  const scriptDir = join(repoRoot, "scripts");
  const runner = inFolder(new BunProcessRunner(), cwd);
  const store = storeFor(durability, repo, homeOf(runner, cwd));
  const portsIn = (name: string, clone: string) => {
    const own = buildSafetyPorts(env, durability, clone);
    return buildDaemonPorts(env, clone, repoRoot, durability, own, name);
  };
  return {
    durability: store,
    safety,
    ...(repo ? { repo } : {}),
    githubWriter: new GhGithubWriter(runner, durability.sideEffects),
    configStore: new FsDaemonConfigStore(cwd),
    runtime: new NodeDaemonRuntime(
      runner,
      daemonRunDir(paths.stateDir, repo),
      cwd,
      scriptDir,
      env.SHIPWRIGHT_TMUX_SOCKET,
    ),
    issues: new GhDaemonIssueSource(runner),
    workers: new ProcessDaemonWorker(runner, cwd, scriptDir, paths.stateDir, env, repo),
    obs: observer(env, cwd, runner, repo),
    org: new GhOrgRepos(runner, paths.stateDir, portsIn),
    pool: new FsFleetPool(paths.home, repo, RunHistoryReader.fromEnv(env)),
    notifier: new FetchDaemonNotifier(),
    now: () => Date.now(),
    testMode: env.SHIPWRIGHT_TEST_MODE === "1",
    machine: sharesDurability(env) ? hostname() : "",
  };
}
