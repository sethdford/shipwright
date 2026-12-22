/** Application use cases for `shipwright fleet`. */
import {
  buildInitFleetConfigJson,
  buildManagedDaemonConfigJson,
  type FleetConfig,
  type FleetRepoConfig,
  type FleetRepoState,
  formatFleetEventJsonl,
  parseFleetArgs,
  parseFleetConfig,
  parseFleetState,
  repoBasename,
  serializeFleetState,
  sessionNameForRepo,
} from "../domain/fleet";
import { computeFleetMetrics } from "../domain/fleet-metrics";
import {
  type FleetStatusRow,
  renderFleetHelp,
  renderFleetMetricsJson,
  renderFleetMetricsTable,
  renderFleetStatusTable,
} from "../domain/fleet-render";
import type { FleetIO, FleetPort } from "../fleet-ports";

const emit = (port: FleetPort, type: string, fields: Readonly<Record<string, string | number>>) =>
  port.emitEventLine(type, fields, formatFleetEventJsonl(port.nowIso(), type, fields));

function loadValidConfig(
  port: FleetPort,
  io: FleetIO,
  configPath: string | null,
): FleetConfig | null {
  const file = configPath?.trim() || ".claude/fleet-config.json";
  const raw = port.readTextFile(file);
  if (raw === null) {
    io.err(`✗ Fleet config not found: ${file}`);
    io.out("▸ Run shipwright fleet init to generate one");
    return null;
  }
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

async function startOneRepo(
  port: FleetPort,
  io: FleetIO,
  repo: FleetRepoConfig,
  config: FleetConfig,
): Promise<FleetRepoState | null> {
  const repoPath = repo.path;
  if (!port.dirExists(repoPath)) {
    io.out(`⚠ Repo not found: ${repoPath} — skipping`);
    return null;
  }
  if (!port.isGitRepo(repoPath)) {
    io.out(`⚠ Not a git repo: ${repoPath} — skipping`);
    return null;
  }
  const session = sessionNameForRepo(repoPath);
  if (await port.tmuxHasSession(session)) {
    io.out(`⚠ Session already exists: ${session} — skipping`);
    return null;
  }
  const managedPath = `${repoPath}/.claude/.fleet-daemon-config.json`;
  const userPath = `${repoPath}/.claude/daemon-config.json`;
  port.writeTextAtomic(managedPath, buildManagedDaemonConfigJson(repo, config.defaults));
  const cfgFlag = port.fileExists(userPath) ? userPath : managedPath;
  await port.tmuxStartDaemonSession(session, repoPath, cfgFlag);
  const name = repoBasename(repoPath);
  io.out(`▸ Starting ${name} → tmux session ${session}`);
  return {
    path: repoPath,
    session,
    template: repo.template ?? config.defaults.pipeline_template,
    max_parallel: repo.max_parallel ?? config.defaults.max_parallel,
    started_at: port.nowIso(),
  };
}

/** A daemon that can't work ends at once, so only the ones still there after a moment have started. */
async function keepRunning(
  port: FleetPort,
  io: FleetIO,
  launched: readonly FleetRepoState[],
): Promise<readonly FleetRepoState[]> {
  if (launched.length > 0) await port.settle();
  const running: FleetRepoState[] = [];
  for (const repo of launched) {
    const name = repoBasename(repo.path);
    if (await port.tmuxHasSession(repo.session)) {
      io.out(`✓ Started ${name}`);
      running.push(repo);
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

  const launched: FleetRepoState[] = [];
  for (const repo of config.repos) {
    const entry = await startOneRepo(port, io, repo, config);
    if (entry) launched.push(entry);
  }
  const running = await keepRunning(port, io, launched);
  const reposState = Object.fromEntries(running.map((r) => [repoBasename(r.path), r]));
  const [started, skipped] = [running.length, config.repos.length - launched.length];
  const failed = launched.length - started;
  port.writeTextAtomic(
    port.fleetStatePath(),
    serializeFleetState({ started_at: port.nowIso(), repos: reposState }),
  );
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
  if (state?.rebalancer_pid) {
    port.stopBackgroundPid(state.rebalancer_pid);
    io.out(`✓ Stopped worker pool rebalancer (PID: ${state.rebalancer_pid})`);
  }
  if (state?.distributed_loop_pid) {
    port.stopBackgroundPid(state.distributed_loop_pid);
    io.out(`✓ Stopped distributed worker loop (PID: ${state.distributed_loop_pid})`);
  }
  let stopped = 0;
  for (const [repoName, info] of entries) {
    if (await port.tmuxHasSession(info.session)) {
      await port.tmuxStopSession(info.session);
      io.out(`✓ Stopped ${repoName}`);
      stopped++;
    } else io.out(`⚠ Session not found: ${info.session} — already stopped?`);
    port.removeFile(`${info.path}/.claude/.fleet-daemon-config.json`);
  }
  port.removeFile(port.fleetStatePath());
  io.out(`\n  Fleet: ${stopped} stopped\n`);
  await emit(port, "fleet.stopped", { repos: stopped });
  return 0;
}

function printFleetStatusMeta(
  port: FleetPort,
  io: FleetIO,
  configPath: string | null,
  rebalancerPid: number | undefined,
): void {
  const cfgRaw = port.readTextFile(configPath?.trim() || ".claude/fleet-config.json");
  const cfg = cfgRaw ? parseFleetConfig(cfgRaw) : null;
  if (cfg?.ok && cfg.config.worker_pool?.enabled) {
    const totalW = cfg.config.worker_pool.total_workers ?? 12;
    io.out(`  Worker Pool: ${totalW} total workers  rebalancer PID: ${rebalancerPid ?? "N/A"}\n`);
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
  printFleetStatusMeta(port, io, configPath, state?.rebalancer_pid);
  const snap = port.readDaemonSnapshot();
  const rows: FleetStatusRow[] = [];
  for (const [repo, info] of entries) {
    rows.push({ repo, running: await port.tmuxHasSession(info.session), ...snap });
  }
  io.out(renderFleetStatusTable(rows));
  return 0;
}

function cmdFleetMetrics(port: FleetPort, io: FleetIO, periodDays: number, json: boolean): number {
  const events = port.runEvents();
  if (events.length === 0) {
    io.err("✗ No runs are recorded on this machine yet");
    io.out("▸ Events are generated when running shipwright daemon or shipwright pipeline");
    return 1;
  }
  const report = computeFleetMetrics(events, periodDays, port.nowEpoch());
  if (!report) {
    io.out(`⚠ No events in the last ${periodDays} day(s)`);
    return 0;
  }
  io.out(json ? renderFleetMetricsJson(report) : renderFleetMetricsTable(report, port.nowIso()));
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
  if (parsed.kind === "metrics") return cmdFleetMetrics(port, io, parsed.periodDays, parsed.json);
  return cmdFleetInit(port, io);
}
