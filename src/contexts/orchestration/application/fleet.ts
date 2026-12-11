import { type FleetStateRepo, parseFleetArgs, parseFleetStateJson } from "../domain/fleet";
import {
  computeFleetMetrics,
  parseEventsJsonl,
  serializeFleetConfigTemplate,
  serializeFleetState,
} from "../domain/fleet-metrics";
import {
  type FleetStatusRow,
  renderFleetHelp,
  renderFleetMetricsHuman,
  renderFleetMetricsJson,
  renderFleetStatus,
} from "../domain/fleet-render";
import type { FleetPorts } from "../fleet-ports";
import {
  emitFleetEvent,
  type FleetIO,
  fleetStatePath,
  loadFleetConfig,
  resolvePathFromCwd,
  startOneRepo,
} from "./fleet-helpers";

export type { FleetIO };

async function fleetStart(ports: FleetPorts, configPath: string, io: FleetIO): Promise<number> {
  io.out(`━━━ shipwright fleet v${ports.version} — start ━━━`);
  io.out("");
  if (!(await ports.tmux.hasTmux())) {
    io.err("✗ tmux is required for fleet mode");
    return 1;
  }
  const config = loadFleetConfig(ports, configPath, io);
  if (!config) return 1;
  ports.fs.mkdirp(ports.fleetDir);
  const stateRepos: Record<string, FleetStateRepo> = {};
  let started = 0;
  let skipped = 0;
  for (const repo of config.repos) {
    const out = await startOneRepo(ports, repo, io);
    if (out.started) {
      stateRepos[out.name] = out.entry;
      started += 1;
    } else {
      skipped += 1;
    }
  }
  ports.fs.writeText(
    fleetStatePath(ports),
    serializeFleetState({ startedAt: new Date(ports.now()).toISOString(), repos: stateRepos }),
  );
  io.out("");
  io.out(`  Fleet: ${started} started`);
  if (skipped > 0) io.out(`         ${skipped} skipped`);
  await emitFleetEvent(ports, "fleet.started", { repos: started, skipped });
  return 0;
}

async function fleetStop(ports: FleetPorts, io: FleetIO): Promise<number> {
  io.out(`━━━ shipwright fleet v${ports.version} — stop ━━━`);
  io.out("");
  const sp = fleetStatePath(ports);
  const raw = ports.fs.exists(sp) ? ports.fs.readText(sp) : null;
  if (!raw || !raw.ok) {
    io.err("✗ No fleet state found — is the fleet running?");
    io.out("▸ Start with: shipwright fleet start");
    return 1;
  }
  const state = parseFleetStateJson(raw.value);
  const entries = state ? Object.entries(state.repos) : [];
  let stopped = 0;
  for (const [repoName, info] of entries) {
    if (await ports.tmux.hasSession(info.session)) {
      await ports.tmux.sendInterrupt(info.session);
      await ports.tmux.killSession(info.session);
      io.out(`✓ Stopped ${repoName}`);
      stopped += 1;
    } else {
      io.out(`⚠ Session not found: ${info.session} — already stopped?`);
    }
  }
  ports.fs.removeFile(sp);
  io.out("");
  io.out(`  Stopped ${stopped} daemon(s)`);
  await emitFleetEvent(ports, "fleet.stopped", { repos: stopped });
  return 0;
}

function readDaemonSummary(ports: FleetPorts) {
  const path = ports.fs.join(ports.fleetDir, "daemon-state.json");
  const raw = ports.fs.exists(path) ? ports.fs.readText(path) : null;
  if (!raw || !raw.ok) return { active: "-", queued: "-", done: "-", lastPoll: "-" };
  try {
    const obj = JSON.parse(raw.value) as Record<string, unknown>;
    const countOf = (v: unknown) => (Array.isArray(v) ? String(v.length) : String(v ?? 0));
    const poll =
      typeof obj.last_poll === "string" && obj.last_poll.length >= 19
        ? obj.last_poll.slice(11, 19)
        : "-";
    return {
      active: countOf(obj.active_jobs),
      queued: countOf(obj.queued),
      done: countOf(obj.completed),
      lastPoll: poll,
    };
  } catch {
    return { active: "-", queued: "-", done: "-", lastPoll: "-" };
  }
}

async function fleetStatus(ports: FleetPorts, io: FleetIO): Promise<number> {
  const sp = fleetStatePath(ports);
  const raw = ports.fs.exists(sp) ? ports.fs.readText(sp) : null;
  if (!raw || !raw.ok) {
    io.out(`━━━ shipwright fleet v${ports.version} — dashboard ━━━`);
    io.out("⚠ No fleet running");
    io.out("▸ Start with: shipwright fleet start");
    return 0;
  }
  const state = parseFleetStateJson(raw.value);
  const entries = state ? Object.entries(state.repos) : [];
  if (entries.length === 0) {
    io.out("⚠ Fleet state is empty");
    return 0;
  }
  const summary = readDaemonSummary(ports);
  const rows: FleetStatusRow[] = [];
  for (const [repo, info] of entries) {
    rows.push({ repo, running: await ports.tmux.hasSession(info.session), ...summary });
  }
  io.out(renderFleetStatus(ports.version, new Date(ports.now()).toISOString(), rows));
  return 0;
}

function fleetMetrics(
  ports: FleetPorts,
  periodDays: number,
  jsonOutput: boolean,
  io: FleetIO,
): number {
  if (!ports.fs.exists(ports.eventsPath)) {
    io.err(`✗ No events file found at ${ports.eventsPath}`);
    io.out("▸ Events are generated when running shipwright daemon or shipwright pipeline");
    return 1;
  }
  const raw = ports.fs.readText(ports.eventsPath);
  if (!raw.ok) {
    io.err(`✗ No events file found at ${ports.eventsPath}`);
    return 1;
  }
  const summary = computeFleetMetrics(
    parseEventsJsonl(raw.value),
    periodDays,
    Math.floor(ports.now() / 1000),
  );
  if (!summary) {
    io.out(`⚠ No events in the last ${periodDays} day(s)`);
    return 0;
  }
  io.out(
    jsonOutput
      ? renderFleetMetricsJson(summary)
      : renderFleetMetricsHuman(summary, new Date(ports.now()).toISOString()),
  );
  return 0;
}

function fleetInit(ports: FleetPorts, io: FleetIO): number {
  const relConfig = ".claude/fleet-config.json";
  const fullConfig = resolvePathFromCwd(ports, relConfig);
  if (ports.fs.exists(fullConfig)) {
    io.out(`⚠ Config file already exists: ${relConfig}`);
    io.out("▸ Delete it first if you want to regenerate");
    return 0;
  }
  const parent = ports.fs.dirname(ports.cwd);
  const detected = ports.fs
    .listDir(parent)
    .filter((name) => !name.startsWith("."))
    .sort()
    .map((name) => ports.fs.join(parent, name))
    .filter((dir) => ports.fs.isDir(ports.fs.join(dir, ".git")));
  ports.fs.mkdirp(resolvePathFromCwd(ports, ".claude"));
  ports.fs.writeText(fullConfig, serializeFleetConfigTemplate(detected));
  io.out(`✓ Generated fleet config: ${relConfig}`);
  io.out(`  Detected ${detected.length} repo(s) in parent directory`);
  return 0;
}

export async function runFleetCommand(
  args: readonly string[],
  ports: FleetPorts,
  io: FleetIO,
): Promise<number> {
  const opts = parseFleetArgs(args);
  if (opts.subcommand === "help") {
    io.out(renderFleetHelp(ports.version));
    return 0;
  }
  if (opts.subcommand === "init") return fleetInit(ports, io);
  if (opts.subcommand === "start") return fleetStart(ports, opts.configPath, io);
  if (opts.subcommand === "stop") return fleetStop(ports, io);
  if (opts.subcommand === "status") return fleetStatus(ports, io);
  if (opts.subcommand === "metrics")
    return fleetMetrics(ports, opts.periodDays, opts.jsonOutput, io);
  if (opts.subcommand === "discover") return ports.runDiscover(args.slice(1));
  io.err(`✗ Unknown command: ${opts.rawSubcommand}`);
  io.out(renderFleetHelp(ports.version));
  return 1;
}
