/** Application use cases for `shipwright remote`. */
import {
  addMachineToRegistry,
  findMachine,
  isLocalhost,
  type MachineHealthRow,
  type MachinesRegistry,
  parseHealthOutput,
  parseMachinesRegistry,
  parseRemoteArgs,
  type RemoteOptions,
  removeMachineFromRegistry,
  serializeMachinesRegistry,
  validateAddMachine,
} from "../domain/remote";
import {
  renderMachineHealthTable,
  renderMachineListTable,
  renderRemoteHelp,
} from "../domain/remote-render";
import type { RemoteIO, RemotePort } from "../remote-ports";

function loadOrInitRegistry(port: RemotePort, io: RemoteIO): MachinesRegistry | null {
  const raw = port.readMachinesRaw();
  if (raw === null) {
    const empty: MachinesRegistry = { machines: [] };
    port.writeMachinesRaw(serializeMachinesRegistry(empty));
    return empty;
  }
  const parsed = parseMachinesRegistry(raw);
  if (!parsed) {
    io.err(`✗ Corrupted machines file: ${port.machinesFilePath()}`);
    return null;
  }
  return parsed;
}

async function verifyInstallAndSsh(
  port: RemotePort,
  io: RemoteIO,
  name: string,
  host: string,
  sshUser: string | null,
  swPath: string,
): Promise<boolean> {
  if (!isLocalhost(host)) {
    io.out(`▸ Testing SSH connectivity to ${host}...`);
    const target = sshUser ? `${sshUser}@${host}` : host;
    if (!(await port.sshCheckConnectivity(host, sshUser))) {
      io.err(`✗ Cannot connect to ${target} via SSH`);
      io.out("");
      io.out("  Ensure SSH access is configured:");
      io.out(`    ssh-copy-id ${target}`);
      io.out(`    ssh ${target} echo ok`);
      return false;
    }
    io.out("✓ SSH connection verified");
  }
  io.out(`▸ Checking shipwright installation at ${swPath}...`);
  const localCheck = () => (port.localFileExists(`${swPath}/scripts/sw`) ? "found" : "missing");
  const check = isLocalhost(host)
    ? localCheck()
    : await port.sshCheckShipwright(host, sshUser, swPath);
  if (check === "missing") {
    io.out(`⚠ Shipwright not found at ${swPath} on ${host}`);
    io.out(`▸ Use shipwright remote deploy ${name} after registering to install`);
  } else if (check === "error") {
    io.out(`⚠ Could not verify shipwright installation on ${host}`);
  } else {
    io.out(`✓ Shipwright found at ${swPath}`);
  }
  return true;
}

async function persistAddedMachine(
  port: RemotePort,
  io: RemoteIO,
  reg: MachinesRegistry,
  name: string,
  opts: RemoteOptions,
  role: "primary" | "worker",
  maxWorkers: number,
): Promise<number> {
  const updated = addMachineToRegistry(reg, {
    name,
    host: opts.host,
    role,
    ssh_user: opts.user || null,
    shipwright_path: opts.path,
    max_workers: maxWorkers,
    registered_at: port.nowIso(),
  });
  port.writeMachinesRaw(serializeMachinesRegistry(updated));
  await port.recordEvent("remote.add", {
    machine: name,
    host: opts.host,
    role,
    max_workers: String(maxWorkers),
  });
  io.out(`✓ Registered machine: ${name} (${opts.host}, ${role}, ${maxWorkers} workers)`);
  return 0;
}

async function cmdAdd(
  port: RemotePort,
  io: RemoteIO,
  name: string,
  opts: RemoteOptions,
): Promise<number> {
  const valid = validateAddMachine(name, opts);
  if (!valid.ok) {
    io.err(`✗ ${valid.error}`);
    if (valid.showUsage) {
      io.out("");
      io.out("  Usage: shipwright remote add <name> --host <host> --path <path>");
    }
    return 1;
  }
  const reg = loadOrInitRegistry(port, io);
  if (!reg) return 1;
  if (findMachine(reg, name)) {
    io.err(`✗ Machine '${name}' already registered`);
    io.out(`▸ Use shipwright remote remove ${name} first`);
    return 1;
  }
  if (!(await verifyInstallAndSsh(port, io, name, opts.host, opts.user || null, opts.path))) {
    return 1;
  }
  return persistAddedMachine(port, io, reg, name, opts, valid.role, valid.maxWorkers);
}

async function cmdRemove(
  port: RemotePort,
  io: RemoteIO,
  name: string,
  stopDaemon: boolean,
): Promise<number> {
  if (!name) {
    io.err("✗ Machine name is required");
    io.out("");
    io.out("  Usage: shipwright remote remove <name>");
    return 1;
  }
  const reg = loadOrInitRegistry(port, io);
  if (!reg) return 1;
  const machine = findMachine(reg, name);
  if (!machine) {
    io.err(`✗ Machine '${name}' not found in registry`);
    return 1;
  }
  if (stopDaemon) {
    io.out(`▸ Stopping daemon on ${name}...`);
    const stopped = await port.stopDaemonOnMachine(machine);
    io.out(
      stopped
        ? `✓ Daemon stopped on ${name}`
        : `⚠ Could not stop daemon on ${name} (may not be running)`,
    );
  }
  port.writeMachinesRaw(serializeMachinesRegistry(removeMachineFromRegistry(reg, name)));
  await port.recordEvent("remote.remove", { machine: name });
  io.out(`✓ Removed machine: ${name}`);
  return 0;
}

function cmdList(port: RemotePort, io: RemoteIO, json: boolean): number {
  const reg = loadOrInitRegistry(port, io);
  if (!reg) return 1;
  if (reg.machines.length === 0) {
    io.out("");
    io.out("  No machines registered.");
    io.out("  Register one with: shipwright remote add <name> --host <host> --path <path>");
    io.out("");
    return 0;
  }
  if (json) {
    io.out(serializeMachinesRegistry(reg).trimEnd());
    return 0;
  }
  io.out(renderMachineListTable(reg.machines));
  return 0;
}

async function cmdStatus(port: RemotePort, io: RemoteIO): Promise<number> {
  const reg = loadOrInitRegistry(port, io);
  if (!reg) return 1;
  if (reg.machines.length === 0) {
    io.out("");
    io.out("  No machines registered.");
    io.out("");
    return 0;
  }
  const rows: MachineHealthRow[] = [];
  for (const machine of reg.machines) {
    const raw = await port.probeMachineHealth(machine);
    const parsed = parseHealthOutput(raw, isLocalhost(machine.host));
    rows.push({ machine, ...parsed });
  }
  io.out(renderMachineHealthTable(rows, port.nowDisplay()));
  return 0;
}

async function cmdDeploy(port: RemotePort, io: RemoteIO, name: string): Promise<number> {
  if (!name) {
    io.err("✗ Machine name is required");
    io.out("");
    io.out("  Usage: shipwright remote deploy <name>");
    return 1;
  }
  const reg = loadOrInitRegistry(port, io);
  if (!reg) return 1;
  const machine = findMachine(reg, name);
  if (!machine) {
    io.err(`✗ Machine '${name}' not found in registry`);
    return 1;
  }
  if (isLocalhost(machine.host)) {
    io.err("✗ Cannot deploy to localhost — shipwright is already local");
    io.out("▸ Use shipwright upgrade --apply to update the local installation");
    return 1;
  }
  io.out(`▸ Deploying shipwright to ${name} (${machine.host})...`);
  io.out("");
  const res = await port.deployToRemote(machine);
  if (!res.ok) {
    io.err(
      res.failedStep === "mkdir"
        ? `✗ Failed to create directory ${machine.shipwright_path} on ${machine.host}`
        : "✗ rsync failed",
    );
    return 1;
  }
  if (res.installWarn) io.out("⚠ install.sh returned non-zero (may need manual intervention)");
  if (res.verifiedVersion) io.out(`✓ Verified: ${res.verifiedVersion}`);
  else io.out("⚠ Could not verify installation — check manually");
  await port.recordEvent("remote.deploy", { machine: name, host: machine.host });
  io.out("");
  io.out(`✓ Deployment complete for ${name}`);
  io.out("");
  return 0;
}

export async function runRemote(
  args: readonly string[],
  port: RemotePort,
  io: RemoteIO,
  version: string,
): Promise<number> {
  const parsed = parseRemoteArgs(args);
  if (parsed.kind === "help") {
    io.out(renderRemoteHelp(version));
    return 0;
  }
  if (parsed.kind === "unknown-option") {
    io.err(`✗ Unknown option: ${parsed.option}`);
    return 1;
  }
  if (parsed.kind === "unknown") {
    io.err(`✗ Unknown command: ${parsed.raw}`);
    io.out("");
    io.out(renderRemoteHelp(version));
    return 1;
  }
  if (parsed.kind === "add") return cmdAdd(port, io, parsed.name, parsed.opts);
  if (parsed.kind === "remove") return cmdRemove(port, io, parsed.name, parsed.stopDaemon);
  if (parsed.kind === "list") return cmdList(port, io, parsed.json);
  if (parsed.kind === "status") return cmdStatus(port, io);
  return cmdDeploy(port, io, parsed.name);
}
