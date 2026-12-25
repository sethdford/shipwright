import { join } from "node:path";
import type { RepoModelPorts, RoutingPorts } from "../../contexts/intelligence";
import type { VerifierPorts } from "../../contexts/quality";
import type { Durability } from "../../shared/kernel/durability";
import { commandAgent } from "../delivery/command-agent";
import { type ClosableDurability, openDurability } from "../durability/open-durability";
import { GitHistorySource } from "../git/git-history-source";
import { GitLocalChange } from "../git/git-local-change";
import { GitRepoSource } from "../git/git-repo-source";
import { GitSurvivalSource } from "../git/git-survival-source";
import { GhClosedPulls } from "../github/gh-closed-pulls";
import { GhPullFiles } from "../github/gh-pull-files";
import { resolvePaths } from "../paths";
import { BunProcessRunner } from "../process/bun-process-runner";
import { DurabilityRoutingLog } from "./durability-routing-log";
import { DurabilityScoreLog } from "./durability-score-log";
import { DurabilityVerifierStore } from "./durability-verifier-store";
import { SqliteModelStore } from "./sqlite-model-store";

/** Lazy per-command durability handle that closes cleanly when the command finishes. */
export function durabilitySession(env: Readonly<Record<string, string | undefined>>) {
  let db: ClosableDurability | undefined;
  return {
    get: (): Durability => {
      db ??= openDurability(env);
      return db;
    },
    close: async () => db?.close(),
  };
}

/** Adapters for the repository world model (ADR-0016): working tree via git, cache in a file of its own. */
export function buildRepoModelPorts(
  env: Readonly<Record<string, string | undefined>>,
): RepoModelPorts {
  const { stateDir } = resolvePaths(env);
  return {
    source: new GitRepoSource(new BunProcessRunner()),
    store: new SqliteModelStore(join(stateDir, "repo-model.db")),
    now: () => new Date().toISOString(),
    history: new GitHistorySource(new BunProcessRunner(), join(stateDir, "repo-model")),
  };
}

/** Adaptive compute router ports backed by the durability journal (ADR-0005, ADR-0014). */
export function buildRoutingPorts(
  env: Readonly<Record<string, string | undefined>>,
  durability: Durability = openDurability(env),
): RoutingPorts {
  return {
    log: new DurabilityRoutingLog(durability),
    now: () => Date.now(),
  };
}

/** Adapters for the merge verifier: read-only git/GitHub, durability store, critic agent. */
export function buildVerifierPorts(
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
  durability: Durability = openDurability(env),
): VerifierPorts {
  const runner = new BunProcessRunner();
  return {
    now: () => Date.now(),
    pulls: new GhClosedPulls(runner),
    files: new GhPullFiles(runner),
    change: new GitLocalChange(runner, cwd),
    store: new DurabilityVerifierStore(durability),
    agent: commandAgent(env, runner, durability, "verify"),
    survival: new GitSurvivalSource(runner, cwd),
    scores: new DurabilityScoreLog(durability),
  };
}
