import { formatEventJsonLine } from "../domain/fix";
import {
  type FleetConfig,
  type FleetStateRepo,
  parseFleetConfigJson,
  type ResolvedFleetRepo,
  sessionNameForRepo,
} from "../domain/fleet";
import { serializeManagedDaemonConfig } from "../domain/fleet-metrics";
import type { FleetPorts } from "../fleet-ports";
import { appendDaemonEvent } from "./daemon-journal";

export interface FleetIO {
  out(text: string): void;
  err(text: string): void;
}

export const fleetStatePath = (ports: FleetPorts): string =>
  ports.fs.join(ports.fleetDir, "fleet-state.json");

export const resolvePathFromCwd = (ports: FleetPorts, p: string): string =>
  p.startsWith("/") ? p : ports.fs.join(ports.cwd, p);

export async function emitFleetEvent(
  ports: FleetPorts,
  type: string,
  fields: Readonly<Record<string, string | number>>,
): Promise<void> {
  const ms = ports.now();
  const iso = new Date(ms).toISOString();
  const epoch = Math.floor(ms / 1000);
  await appendDaemonEvent(ports.durability, type, iso, { ...fields, ts_epoch: epoch }, "fleet");
  ports.fs.appendText(ports.eventsPath, formatEventJsonLine(type, fields, iso, epoch));
}

export function loadFleetConfig(
  ports: FleetPorts,
  configPath: string,
  io: FleetIO,
): FleetConfig | null {
  const target = configPath || ".claude/fleet-config.json";
  const full = resolvePathFromCwd(ports, target);
  if (!ports.fs.exists(full)) {
    io.err(`✗ Fleet config not found: ${target}`);
    io.out("▸ Run shipwright fleet init to generate one");
    return null;
  }
  io.err(`▸ Loading fleet config: ${target}`);
  const raw = ports.fs.readText(full);
  if (!raw.ok) {
    io.err(`✗ Fleet config not found: ${target}`);
    return null;
  }
  const parsed = parseFleetConfigJson(raw.value);
  if (!parsed.ok) {
    io.err(
      parsed.reason === "invalid_json"
        ? `✗ Invalid JSON in ${target}`
        : `✗ No repos configured in ${target}`,
    );
    return null;
  }
  return parsed.config;
}

async function canStartRepo(
  ports: FleetPorts,
  repoPath: string,
  session: string,
  io: FleetIO,
): Promise<boolean> {
  if (!ports.fs.isDir(repoPath)) {
    io.out(`⚠ Repo not found: ${repoPath} — skipping`);
    return false;
  }
  if (!ports.fs.isDir(ports.fs.join(repoPath, ".git"))) {
    io.out(`⚠ Not a git repo: ${repoPath} — skipping`);
    return false;
  }
  if (await ports.tmux.hasSession(session)) {
    io.out(`⚠ Session already exists: ${session} — skipping`);
    return false;
  }
  return true;
}

export async function startOneRepo(
  ports: FleetPorts,
  repo: ResolvedFleetRepo,
  io: FleetIO,
): Promise<
  | { readonly started: true; readonly name: string; readonly entry: FleetStateRepo }
  | { readonly started: false }
> {
  const repoPath = ports.fs.expandHome(repo.path);
  const repoName = ports.fs.basename(repoPath);
  const session = sessionNameForRepo(repoName);
  if (!(await canStartRepo(ports, repoPath, session, io))) return { started: false };
  const cfgDir = ports.fs.join(repoPath, ".claude");
  ports.fs.mkdirp(cfgDir);
  const managedCfg = ports.fs.join(cfgDir, ".fleet-daemon-config.json");
  ports.fs.writeText(managedCfg, serializeManagedDaemonConfig(repo));
  const userCfg = ports.fs.join(cfgDir, "daemon-config.json");
  const cfgFlag = ports.fs.exists(userCfg) ? `--config ${userCfg}` : `--config ${managedCfg}`;
  const daemonCmd = `cd '${repoPath}' && '${ports.fs.join(ports.scriptDir, "sw-daemon.sh")}' start ${cfgFlag}`;
  const res = await ports.tmux.newSession(session, daemonCmd);
  if (!res.ok) {
    io.err(`✗ Failed to start ${repoName}: ${res.error.message}`);
    return { started: false };
  }
  io.out(`✓ Started ${repoName} → tmux session ${session}`);
  return {
    started: true,
    name: repoName,
    entry: {
      path: repoPath,
      session,
      template: repo.template,
      maxParallel: repo.maxParallel,
      startedAt: new Date(ports.now()).toISOString(),
    },
  };
}
