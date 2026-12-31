/** Application use cases for `shipwright fleet`. */
import { eventLine } from "../../../shared/kernel/event-log";
import {
  buildInitFleetConfigJson,
  buildManagedDaemonConfigJson,
  type FleetConfig,
  type FleetRepoConfig,
  type FleetRepoState,
  fleetName,
  parseFleetArgs,
  parseFleetConfig,
  parseFleetState,
  repoBasename,
  serializeFleetState,
  sessionNameFor,
  type WorkerPool,
} from "../domain/fleet";
import {
  type FleetStatusRow,
  renderFleetHelp,
  renderFleetStatusTable,
} from "../domain/fleet-render";
import type { FleetIO, FleetPort } from "../fleet-ports";
import { showFleetMetrics } from "./fleet-metrics-report";

const emit = (port: FleetPort, type: string, fields: Readonly<Record<string, string | number>>) =>
  port.emitEventLine(type, fields, eventLine(port.nowIso(), type, fields));

/** The text of the config, or null after saying that there is no such file. */
function readConfig(port: FleetPort, io: FleetIO, file: string): string | null {
  const raw = port.readTextFile(file);
  if (raw === null) {
    io.err(`✗ Fleet config not found: ${file}`);
    io.out("▸ Run shipwright fleet init to generate one");
  }
  return raw;
}

function loadValidConfig(
  port: FleetPort,
  io: FleetIO,
  configPath: string | null,
): FleetConfig | null {
  const file = configPath?.trim() || ".claude/fleet-config.json";
  const raw = readConfig(port, io, file);
  if (raw === null) return null;
  io.err(`▸ Loading fleet config: ${file}`);
  const parsed = parseFleetConfig(raw);
  if (!parsed.ok) {
    io.err(
      parsed.error === "invalid_json"
        ? `✗ Invalid JSON in ${file}`
        : `✗ No repos configured in ${file}`,
    );
    return null;
  }
  return parsed.config;
}

/** A daemon under the name that the fleet has for its repository. */
type Launched = readonly [string, FleetRepoState];

async function startOneRepo(
  port: FleetPort,
  io: FleetIO,
  repo: FleetRepoConfig,
  config: FleetConfig,
): Promise<Launched | null> {
  const repoPath = repo.path;
  if (!port.dirExists(repoPath)) {
    io.out(`⚠ Repo not found: ${repoPath} — skipping`);
    return null;
  }
  if (!port.isGitRepo(repoPath)) {
    io.out(`⚠ Not a git repo: ${repoPath} — skipping`);
    return null;
  }
  const name = fleetName(repoPath, config.repos);
  const session = sessionNameFor(name);
  if (await port.tmuxHasSession(session)) {
    io.out(`⚠ Session already exists: ${session} — skipping`);
    return null;
  }
  const managedPath = `${repoPath}/.claude/.fleet-daemon-config.json`;
  const userPath = `${repoPath}/.claude/daemon-config.json`;
  port.writeTextAtomic(managedPath, buildManagedDaemonConfigJson(repo, config.defaults));
  const cfgFlag = port.fileExists(userPath) ? userPath : managedPath;
  const ofRepo = await port.repoName(repoPath);
  await port.tmuxStartDaemonSession(session, repoPath, cfgFlag, ofRepo);
  io.out(`▸ Starting ${name} → tmux session ${session}`);
  const state = {
    path: repoPath,
    repo: ofRepo,
    session,
    template: repo.template ?? config.defaults.pipeline_template,
    max_parallel: repo.max_parallel ?? config.defaults.max_parallel,
    started_at: port.nowIso(),
  };
  return [name, state];
}

/** A daemon that can't work ends at once, so only the ones still there after a moment have started. */
async function keepRunning(
  port: FleetPort,
  io: FleetIO,
  launched: readonly Launched[],
): Promise<readonly Launched[]> {
  if (launched.length > 0) await port.settle();
  const running: Launched[] = [];
  for (const [name, repo] of launched) {
    if (await port.tmuxHasSession(repo.session)) {
      io.out(`✓ Started ${name}`);
      running.push([name, repo]);
    } else {
      io.err(
        `✗ The daemon of ${name} ended at once. To see why, run there: shipwright daemon start`,
      );
    }
  }
  return running;
}

async function cmdFleetStart(
  port: FleetPort,
  io: FleetIO,
  configPath: string | null,
  version: string,
): Promise<number> {
  io.out(`━━━ shipwright fleet v${version} — start ━━━\n`);
  if (!(await port.hasTmux())) {
    io.err("✗ tmux is required for fleet mode");
    return 1;
  }
  const config = loadValidConfig(port, io, configPath);
  if (!config) return 1;

  const launched: Launched[] = [];
  for (const repo of config.repos) {
    const entry = await startOneRepo(port, io, repo, config);
    if (entry) launched.push(entry);
  }
  const { worker_pool } = config;
  const write = (repos: readonly Launched[]) => {
    const all = { started_at: port.nowIso(), repos: Object.fromEntries(repos), worker_pool };
    port.writeTextAtomic(port.fleetStatePath(), serializeFleetState(all));
  };
  // Before their first look too: the daemons read here how many workers they share.
  write(launched);
  const running = await keepRunning(port, io, launched);
  write(running);
  const [started, skipped] = [running.length, config.repos.length - launched.length];
  const failed = launched.length - started;
  io.out("\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
  io.out(`  Fleet: ${started} started`);
  if (skipped > 0) io.out(`         ${skipped} skipped`);
  if (failed > 0) io.out(`         ${failed} failed`);
  io.out("\n  View dashboard:  shipwright fleet status");
  io.out("  View metrics:    shipwright fleet metrics");
  io.out("  Stop all:        shipwright fleet stop\n");
  await emit(port, "fleet.started", { repos: started, skipped, failed });
  return failed > 0 ? 1 : 0;
}

async function cmdFleetStop(port: FleetPort, io: FleetIO, version: string): Promise<number> {
  io.out(`━━━ shipwright fleet v${version} — stop ━━━\n`);
  const raw = port.readTextFile(port.fleetStatePath());
  if (raw === null) {
    io.err("✗ No fleet state found — is the fleet running?");
    io.out("▸ Start with: shipwright fleet start");
    return 1;
  }
  const state = parseFleetState(raw);
  const entries = state ? Object.entries(state.repos) : [];
  if (entries.length === 0) {
    io.out("⚠ No repos in fleet state");
    port.removeFile(port.fleetStatePath());
    return 0;
  }
  const stop = async ([name, { session, path, repo }]: Launched): Promise<boolean> => {
    const runs = await port.tmuxHasSession(session);
    if (runs) await port.stopDaemonSession(session, path, repo);
    io.out(runs ? `✓ Stopped ${name}` : `⚠ Session not found: ${session} — already stopped?`);
    port.removeFile(`${path}/.claude/.fleet-daemon-config.json`);
    return runs;
  };
  // At the same time: each daemon first ends its running jobs.
  const stopped = (await Promise.all(entries.map(stop))).filter(Boolean).length;
  port.removeFile(port.fleetStatePath());
  io.out(`\n  Fleet: ${stopped} stopped\n`);
  await emit(port, "fleet.stopped", { repos: stopped });
  return 0;
}

function printFleetStatusMeta(port: FleetPort, io: FleetIO, pool: WorkerPool | undefined): void {
  if (pool) {
    const { total_workers: total, rebalance_interval_seconds: everyS } = pool;
    io.out(`  Worker pool: ${total} workers for all, shared out anew every ${everyS} s\n`);
  }
  const machines = port.readMachineSummary();
  if (machines && machines.registered > 0) {
    io.out(
      `  Machines: ${machines.registered} registered  ${machines.online} online  ${machines.offline} offline\n`,
    );
  }
}

async function cmdFleetStatus(
  port: FleetPort,
  io: FleetIO,
  configPath: string | null,
  version: string,
): Promise<number> {
  io.out(`\n━━━ shipwright fleet v${version} — dashboard ━━━`);
  io.out(`  ${port.nowIso()}\n`);
  // Only a config that was named: status works without one.
  const named = configPath?.trim();
  if (named && readConfig(port, io, named) === null) return 1;
  const raw = port.readTextFile(port.fleetStatePath());
  if (raw === null) {
    io.out("⚠ No fleet running");
    io.out("▸ Start with: shipwright fleet start");
    return 0;
  }
  const state = parseFleetState(raw);
  const entries = state ? Object.entries(state.repos) : [];
  if (entries.length === 0) {
    io.out("⚠ Fleet state is empty");
    return 0;
  }
  printFleetStatusMeta(port, io, state?.worker_pool);
  const rows: FleetStatusRow[] = [];
  for (const [repo, info] of entries) {
    const snap = await port.readDaemonSnapshot(info.repo);
    rows.push({ repo, running: await port.tmuxHasSession(info.session), ...snap });
  }
  io.out(renderFleetStatusTable(rows));
  return 0;
}

function cmdFleetInit(port: FleetPort, io: FleetIO): number {
  const configFile = ".claude/fleet-config.json";
  if (port.fileExists(configFile)) {
    io.out(`⚠ Config file already exists: ${configFile}`);
    io.out("▸ Delete it first if you want to regenerate");
    return 0;
  }
  const detected = port.listSiblingGitRepos(port.cwd());
  port.writeTextAtomic(configFile, buildInitFleetConfigJson(detected));
  io.out(`✓ Generated fleet config: ${configFile}\n`);
  io.out(`  Detected ${detected.length} repo(s) in parent directory\n`);
  for (const r of detected) io.out(`    • ${repoBasename(r)}  ${r}`);
  if (detected.length > 0) io.out("");
  io.out("Edit the config to add/remove repos and set overrides, then run:");
  io.out("  shipwright fleet start");
  return 0;
}

export async function runFleet(
  args: readonly string[],
  port: FleetPort,
  io: FleetIO,
  version: string,
): Promise<number> {
  const parsed = parseFleetArgs(args);
  if (parsed.kind === "help") {
    io.out(renderFleetHelp(version));
    return 0;
  }
  if (parsed.kind === "invalid") {
    io.err(`✗ ${parsed.message}`);
    return 1;
  }
  if (parsed.kind === "unknown") {
    io.err(`✗ Unknown command: ${parsed.raw}`);
    io.out("");
    io.out(renderFleetHelp(version));
    return 1;
  }
  if (parsed.kind === "discover") {
    const res = await port.runDiscover(parsed.passThrough);
    if (res.stdout) io.out(res.stdout.trimEnd());
    if (res.stderr) io.err(res.stderr.trimEnd());
    return res.exitCode;
  }
  if (parsed.kind === "start") return cmdFleetStart(port, io, parsed.configPath, version);
  if (parsed.kind === "stop") return cmdFleetStop(port, io, version);
  if (parsed.kind === "status") return cmdFleetStatus(port, io, parsed.configPath, version);
  if (parsed.kind === "metrics") return showFleetMetrics(port, io, parsed.periodDays, parsed.json);
  return cmdFleetInit(port, io);
}
