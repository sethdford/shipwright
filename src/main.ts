import { join } from "node:path";
import pkg from "../package.json";
import { buildAgentRunner } from "./adapters/agent/build-agent-runner";
import { buildBenchFactory } from "./adapters/bench/bench-factory";
import { buildLoopPorts, buildPipelinePorts } from "./adapters/delivery/build-delivery-runtime";
import { buildEnvPorts as buildEnvAdapters } from "./adapters/env/build-env-ports";
import { GitAcceptanceWorkspace } from "./adapters/git/git-acceptance-workspace";
import { GitAgentWorktree } from "./adapters/git/git-agent-worktree";
import { GitRepoDocs } from "./adapters/git/git-repo-docs";
import { GitWorkspaces } from "./adapters/git/git-workspaces";
import { buildStewardPorts } from "./adapters/github/build-steward-ports";
import { GhClosedPulls } from "./adapters/github/gh-closed-pulls";
import { GhGithubWriter } from "./adapters/github/gh-github-writer";
import { GhOpenIssues } from "./adapters/github/gh-open-issues";
import { GhPauseLabel } from "./adapters/github/gh-pause-label";
import { GhPullRequests } from "./adapters/github/gh-pull-requests";
import { GhRunHistory } from "./adapters/github/gh-run-history";
import { GhTriagePort } from "./adapters/github/gh-triage-port";
import { FsCiWorkflowPort } from "./adapters/integrations/fs-ci-workflow-port";
import { buildObservabilityPorts } from "./adapters/observability/build-observability-ports";
import { buildDaemonPorts } from "./adapters/orchestration/build-daemon-ports";
import { resolvePaths } from "./adapters/paths";
import { BashCommandRunner, testEnv } from "./adapters/process/bash-command-runner";
import { BunProcessRunner } from "./adapters/process/bun-process-runner";
import { processStdio } from "./adapters/process/stdio-lines";
import { TestGateExecutor } from "./adapters/process/test-gate-executor";
import { buildProofPorts } from "./adapters/proof/build-proof-ports";
import {
  buildRepoModelPorts,
  buildRoutingPorts,
  buildVerifierPorts,
  durabilitySession,
} from "./adapters/state/build-durable-ports";
import { DurabilityCostStore } from "./adapters/state/durability-cost-store";
import { DurabilityDecomposePort } from "./adapters/state/durability-decompose-port";
import { DurabilityMemoryCliStore } from "./adapters/state/durability-memory-cli-store";
import { FilePauseFlag } from "./adapters/state/file-pause-flag";
import { JsonCostLedger } from "./adapters/state/json-cost-ledger";
import { LedgerSpend } from "./adapters/state/ledger-spend";
import { NodeArtifactStore } from "./adapters/state/node-artifact-store";
import { NodeFileReader } from "./adapters/state/node-file-reader";
import type { CliIO, Command, CommandContext } from "./cli/command";
import { commands, findCommand } from "./cli/commands";
import type { DeliveryPorts } from "./contexts/delivery";
import type { SafetyPorts } from "./contexts/orchestration";
import type { AcceptancePorts } from "./contexts/planning";
import type { EnvPorts } from "./contexts/platform";
import {
  type BenchFactory,
  candidateVerifier,
  type QualityPorts,
  type VerifierPorts,
} from "./contexts/quality";

import type { Durability } from "./shared/kernel/durability";

export { buildRepoModelPorts, buildRoutingPorts, buildVerifierPorts };

const consoleIO: CliIO = {
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
};

/** Runs agent-written test or setup code without credentials (#8608): acceptance, tournament. */
const TEST_GATE_SCRIPT = join(import.meta.dir, "..", "scripts", "lib", "test-gate-exec.sh");
const fileReader = new NodeFileReader();
const files = () => fileReader;
const repoDocs = once(() => new GitRepoDocs(new BunProcessRunner(), fileReader));
const stdio = once(processStdio);

/** Acceptance-test ports (ADR-0015). Tests run through test-gate-exec.sh, without credentials. */
function acceptance(root: string = process.cwd()): AcceptancePorts {
  const runner = new BunProcessRunner({ reapGroup: true });
  return {
    ws: new GitAcceptanceWorkspace(runner, root),
    exec: new TestGateExecutor(runner, TEST_GATE_SCRIPT, root),
    artifacts: new NodeArtifactStore(),
  };
}

/** Environment recipes and their cache (ADR-0020); setup commands run through env-exec.sh. */
export function buildEnvPorts(env: Readonly<Record<string, string | undefined>>): EnvPorts {
  return buildEnvAdapters(env, join(import.meta.dir, ".."));
}

/** Adapters for the safety commands (ADR-0007). */
export function buildSafetyPorts(
  env: Readonly<Record<string, string | undefined>>,
  durability: Durability,
): SafetyPorts & { readonly runner: BunProcessRunner } {
  // Files shared with the bash daemon live in ~/.shipwright, which bash uses even when
  // SHIPWRIGHT_STATE_DIR is set (spec §9); read them where bash writes them.
  const legacyDir = join(resolvePaths(env).home, ".shipwright");
  const runner = new BunProcessRunner();
  return {
    runner,
    now: () => Date.now(),
    durability,
    runs: new GhRunHistory(runner),
    pauseFlag: new FilePauseFlag(join(legacyDir, "daemon-pause.flag")),
    pauseLabel: new GhPauseLabel(runner),
    github: new GhGithubWriter(runner, durability.sideEffects),
    costs: new JsonCostLedger(legacyDir),
    pulls: new GhPullRequests(runner),
    issues: new GhOpenIssues(runner),
  };
}

/** Read-only adapters for the scorecard. */
export function buildQualityPorts(env: Readonly<Record<string, string | undefined>>): QualityPorts {
  const legacyDir = join(resolvePaths(env).home, ".shipwright");
  const runner = new BunProcessRunner();
  return {
    now: () => Date.now(),
    pulls: new GhClosedPulls(runner),
    spend: new LedgerSpend(new JsonCostLedger(legacyDir)),
  };
}

/**
 * Adapters for the build tournament. Worktrees go under the state directory, one folder per run, so
 * attempts never appear in the repository's own status or diffs.
 */
export function buildDeliveryPorts(
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
  verifier: () => VerifierPorts = () => buildVerifierPorts(env, cwd),
): DeliveryPorts {
  const runner = new BunProcessRunner();
  const run = `${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}`;
  const root = join(resolvePaths(env).stateDir, "tournaments", run);
  return {
    agent: buildAgentRunner(env, runner),
    workspaces: new GitWorkspaces(runner, cwd, root, testEnv(env)),
    commands: new BashCommandRunner(runner, testEnv(env), TEST_GATE_SCRIPT),
    // The merge verifier is one selection signal and decides adaptive early stop (ADR-0018).
    verifier:
      env.SHIPWRIGHT_VERIFIER?.trim().toLowerCase() === "off"
        ? undefined
        : candidateVerifier(verifier()),
    random: Math.random,
  };
}

function once<T>(make: () => T): () => T {
  let value: T | undefined;
  return () => {
    value ??= make();
    return value;
  };
}

function renderHelp(registry: readonly Command[]): string {
  const rows = registry.map((c) => {
    const label = c.aliases.length > 0 ? `${c.name} (${c.aliases.join(", ")})` : c.name;
    return `  ${label.padEnd(20)} ${c.summary}`;
  });
  return ["USAGE", "  shipwright <command> [args]", "", "COMMANDS", ...rows].join("\n");
}

/** Runs one command; an exception becomes exit 1 with its message on stderr. */
async function runCommand(
  command: Command,
  args: readonly string[],
  ctx: CommandContext,
): Promise<number> {
  try {
    return await command.run(args, ctx);
  } catch (error) {
    ctx.io.err(`✗ ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

/** Top-level help and version, only when they are the whole request; anything more is a command. */
function topLevel(
  argv: readonly string[],
  io: CliIO,
  registry: readonly Command[],
): number | undefined {
  const [name] = argv;
  const alone = argv.length <= 1;
  if (name === undefined || (alone && (name === "--help" || name === "-h"))) {
    io.out(renderHelp(registry));
    return 0;
  }
  if (alone && (name === "--version" || name === "-v")) {
    io.out(pkg.version);
    return 0;
  }
  return undefined;
}

function buildMemoryPort(
  env: Readonly<Record<string, string | undefined>>,
  durability: () => Durability,
): DurabilityMemoryCliStore {
  return new DurabilityMemoryCliStore(
    durability(),
    new BunProcessRunner(),
    () => process.cwd(),
    resolvePaths(env).home,
  );
}

function buildTriagePort(
  env: Readonly<Record<string, string | undefined>>,
  durability: () => Durability,
): GhTriagePort {
  const runner = new BunProcessRunner();
  const dur = durability();
  return new GhTriagePort(runner, new GhGithubWriter(runner, dur.sideEffects), dur, env);
}

/** Ports every command run gets that main() does not take as parameters; each builds on first use. */
function sharedPorts(
  env: Readonly<Record<string, string | undefined>>,
  durability: () => Durability,
  safety: () => SafetyPorts,
) {
  return {
    files,
    repoDocs,
    stdio,
    acceptance,
    routing: once(() => buildRoutingPorts(env, durability())),
    cost: once(() => new DurabilityCostStore(durability(), resolvePaths(env).home)),
    steward: once(() => buildStewardPorts(process.cwd(), env, durability())),
    repoModel: once(() => buildRepoModelPorts(env, durability())),
    environments: once(() => buildEnvPorts(env)),
    proof: (outDir: string | null) =>
      buildProofPorts(env, process.cwd(), join(import.meta.dir, ".."), outDir, durability()),
    worktree: once(() => new GitAgentWorktree(new BunProcessRunner(), process.cwd())),
    observability: once(() => buildObservabilityPorts(env, join(import.meta.dir, ".."))),
    daemon: once(() =>
      buildDaemonPorts(env, process.cwd(), join(import.meta.dir, ".."), durability(), safety()),
    ),
    loop: once(() => buildLoopPorts(env, durability(), () => process.cwd())),
    pipeline: once(() =>
      buildPipelinePorts(env, durability(), () => process.cwd(), join(import.meta.dir, "..")),
    ),
    decompose: once(() => new DurabilityDecomposePort(durability(), new BunProcessRunner(), env)),
    memory: once(() => buildMemoryPort(env, durability)),
    triage: once(() => buildTriagePort(env, durability)),
    ci: once(
      () => new FsCiWorkflowPort(durability(), new BunProcessRunner(), join(import.meta.dir, "..")),
    ),
  };
}

/** Composition root. Adapters are constructed here as commands start needing them. */
export async function main(
  argv: readonly string[],
  io: CliIO = consoleIO,
  registry: readonly Command[] = commands,
  safety?: () => SafetyPorts,
  env: Readonly<Record<string, string | undefined>> = process.env,
  quality: () => QualityPorts = once(() => buildQualityPorts(env)),
  bench: () => BenchFactory = once(() => buildBenchFactory(env, join(import.meta.dir, ".."))),
  verifier?: () => VerifierPorts,
  delivery?: () => DeliveryPorts,
): Promise<number> {
  const [name, ...args] = argv;
  const early = topLevel(argv, io, registry);
  if (early !== undefined || name === undefined) return early ?? 0;
  const command = findCommand(name, registry);
  if (!command) {
    io.err(`✗ Unknown command: ${name}`);
    return 2;
  }
  const session = durabilitySession(env);
  const safetyPorts = safety ?? once(() => buildSafetyPorts(env, session.get()));
  const vPorts = verifier ?? once(() => buildVerifierPorts(env, process.cwd(), session.get()));
  const dPorts = delivery ?? once(() => buildDeliveryPorts(env, process.cwd(), vPorts));
  try {
    return await runCommand(command, args, {
      io,
      version: pkg.version,
      safety: safetyPorts,
      env,
      quality,
      bench,
      verifier: vPorts,
      delivery: dPorts,
      ...sharedPorts(env, session.get, safetyPorts),
    });
  } finally {
    session.close();
  }
}
