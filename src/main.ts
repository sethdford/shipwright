import { join } from "node:path";
import pkg from "../package.json";
import { buildAgentRunner } from "./adapters/agent/build-agent-runner";
import { buildBenchFactory } from "./adapters/bench/bench-factory";
import { buildEnvPorts, buildSharedPorts } from "./adapters/build-shared-ports";
import { resolveDurabilityConfig } from "./adapters/durability/open-durability";
import { GitWorkspaces } from "./adapters/git/git-workspaces";
import { GhClosedPulls } from "./adapters/github/gh-closed-pulls";
import { GhGithubWriter } from "./adapters/github/gh-github-writer";
import { GhOpenIssues } from "./adapters/github/gh-open-issues";
import { GhPauseLabel } from "./adapters/github/gh-pause-label";
import { GhPullRequests } from "./adapters/github/gh-pull-requests";
import { GhRunHistory } from "./adapters/github/gh-run-history";
import { resolvePaths } from "./adapters/paths";
import { BashCommandRunner, testEnv } from "./adapters/process/bash-command-runner";
import { BunProcessRunner } from "./adapters/process/bun-process-runner";
import {
  buildRepoModelPorts,
  buildRoutingPorts,
  buildVerifierPorts,
  durabilitySession,
} from "./adapters/state/build-durable-ports";
import { DurabilityCostLedger } from "./adapters/state/durability-cost-ledger";
import { FilePauseFlag } from "./adapters/state/file-pause-flag";
import { LedgerSpend } from "./adapters/state/ledger-spend";
import { RunHistoryReader } from "./adapters/state/run-history-reader";
import type { CliIO, Command, CommandContext } from "./cli/command";
import { commands, findCommand } from "./cli/commands";
import { checkArgs } from "./cli/refuse-args";
import type { DeliveryPorts } from "./contexts/delivery";
import type { SafetyPorts } from "./contexts/orchestration";
import {
  type BenchFactory,
  candidateVerifier,
  type QualityPorts,
  type VerifierPorts,
} from "./contexts/quality";
import type { Durability } from "./shared/kernel/durability";

export { buildEnvPorts, buildRepoModelPorts, buildRoutingPorts, buildVerifierPorts };

const consoleIO: CliIO = {
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
};

/** Runs agent-written test or setup code without credentials (#8608): acceptance, tournament. */
const TEST_GATE_SCRIPT = join(import.meta.dir, "..", "scripts", "lib", "test-gate-exec.sh");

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
    costs: costLedger(env, durability),
    pulls: new GhPullRequests(runner),
    issues: new GhOpenIssues(runner),
  };
}

/** Everything that was spent: by this deployment, and by the runs on GitHub. */
const costLedger = (env: Readonly<Record<string, string | undefined>>, durability: Durability) =>
  new DurabilityCostLedger(durability, resolvePaths(env).home, RunHistoryReader.fromEnv(env));

/** Read-only adapters for the scorecard. */
export function buildQualityPorts(
  env: Readonly<Record<string, string | undefined>>,
  durability: Durability,
): QualityPorts {
  const runner = new BunProcessRunner();
  return {
    now: () => Date.now(),
    pulls: new GhClosedPulls(runner),
    spend: new LedgerSpend(costLedger(env, durability)),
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
    const checked = await checkArgs(command, args, ctx);
    if (!checked.ok) {
      ctx.io.err(`✗ ${command.name}: ${checked.error}. See: shipwright ${command.name} --help`);
      return 2;
    }
    return await command.run(checked.value, ctx);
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

/** Why the settings name no store that a command could use. Help needs none. */
function unusableStore(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): string | null {
  const store = resolveDurabilityConfig(env);
  return store.ok || args.includes("--help") || args.includes("-h") ? null : store.error;
}

/** Composition root. Adapters are constructed here as commands start needing them. */
export async function main(
  argv: readonly string[],
  io: CliIO = consoleIO,
  registry: readonly Command[] = commands,
  safety?: () => SafetyPorts,
  env: Readonly<Record<string, string | undefined>> = process.env,
  quality?: () => QualityPorts,
  bench: () => BenchFactory = once(() => buildBenchFactory(env, join(import.meta.dir, ".."))),
  verifier?: () => VerifierPorts,
  delivery?: () => DeliveryPorts,
): Promise<number> {
  const [name, ...args] = argv;
  const early = topLevel(argv, io, registry);
  if (early !== undefined || name === undefined) return early ?? 0;
  const command = findCommand(name, registry);
  const refusal = command ? unusableStore(args, env) : `Unknown command: ${name}`;
  if (!command || refusal) {
    io.err(`✗ ${refusal}`);
    return 2;
  }
  const session = durabilitySession(env);
  const safetyPorts = safety ?? once(() => buildSafetyPorts(env, session.get()));
  const qPorts = quality ?? once(() => buildQualityPorts(env, session.get()));
  const vPorts = verifier ?? once(() => buildVerifierPorts(env, process.cwd(), session.get()));
  try {
    return await runCommand(command, args, {
      io,
      version: pkg.version,
      safety: safetyPorts,
      env,
      quality: qPorts,
      bench,
      verifier: vPorts,
      delivery: delivery ?? once(() => buildDeliveryPorts(env, process.cwd(), vPorts)),
      ...buildSharedPorts(env, session.get, safetyPorts),
    });
  } finally {
    await session.close();
  }
}
