/** Application use cases for `shipwright launchd` (macOS launchd & Linux systemd). */
import {
  MACOS_SERVICES,
  parseLaunchdArgs,
  renderLaunchdHelp,
  renderPlist,
  type SupervisorServicePaths,
} from "../domain/launchd";
import type { LaunchdIO, SupervisorPort } from "../launchd-ports";
import { installLinux, runLinuxLogs, statusLinux, uninstallLinux } from "./launchd-linux";

export type { LaunchdIO };

const plistPath = (paths: SupervisorServicePaths, label: string) =>
  `${paths.plistDir}/${label}.plist`;

function writeMacosConnectPlist(
  port: SupervisorPort,
  io: LaunchdIO,
  paths: SupervisorServicePaths,
  swBin: string,
): string | null {
  if (!port.fileExists(paths.teamConfigPath)) {
    io.out(`▸ Skipping connect plist — ${paths.teamConfigPath} not found`);
    return null;
  }
  const connect = plistPath(paths, "com.shipwright.connect");
  port.writeServiceFile(
    connect,
    renderPlist({
      label: "com.shipwright.connect",
      programArguments: [swBin, "connect", "start"],
      workingDirectory: paths.repoDir,
      stdoutPath: `${paths.logDir}/connect.log`,
      stderrPath: `${paths.logDir}/connect.err`,
    }),
  );
  io.out(`✓ Created connect plist: ${connect}`);
  return connect;
}

function writeMacosPlists(
  port: SupervisorPort,
  io: LaunchdIO,
  paths: SupervisorServicePaths,
  swBin: string,
  bunBin: string,
): { daemon: string; dashboard: string; connect: string | null } {
  const daemon = plistPath(paths, "com.shipwright.daemon");
  port.writeServiceFile(
    daemon,
    renderPlist({
      label: "com.shipwright.daemon",
      programArguments: [swBin, "daemon", "start"],
      workingDirectory: paths.repoDir,
      stdoutPath: `${paths.logDir}/daemon.stdout.log`,
      stderrPath: `${paths.logDir}/daemon.stderr.log`,
    }),
  );
  io.out(`✓ Created daemon plist: ${daemon}`);

  const serverFile = `${paths.repoDir}/dashboard/server.ts`;
  if (!port.fileExists(serverFile)) {
    io.out(
      `⚠ server.ts not found at ${serverFile} — dashboard plist will reference a missing file`,
    );
  }
  const dashboard = plistPath(paths, "com.shipwright.dashboard");
  port.writeServiceFile(
    dashboard,
    renderPlist({
      label: "com.shipwright.dashboard",
      programArguments: [bunBin, "run", serverFile],
      workingDirectory: `${paths.repoDir}/dashboard`,
      stdoutPath: `${paths.logDir}/dashboard.stdout.log`,
      stderrPath: `${paths.logDir}/dashboard.stderr.log`,
    }),
  );
  io.out(`✓ Created dashboard plist: ${dashboard}`);
  return { daemon, dashboard, connect: writeMacosConnectPlist(port, io, paths, swBin) };
}

async function installMacos(port: SupervisorPort, io: LaunchdIO): Promise<number> {
  const paths = port.paths();
  io.out("▸ Installing launchd agents...");
  port.ensureDir(paths.plistDir);
  port.ensureDir(paths.logDir);

  const swBin = await port.resolveSwBinary();
  if (!swBin) {
    io.err("✗ Could not find 'sw' binary — make sure Shipwright is installed");
    return 1;
  }
  const bunBin = await port.resolveBunBinary();
  const plists = writeMacosPlists(port, io, paths, swBin, bunBin);

  io.out("▸ Loading launchd services...");
  const entries: Array<[string, string]> = [
    ["daemon", plists.daemon],
    ["dashboard", plists.dashboard],
  ];
  if (plists.connect) entries.push(["connect", plists.connect]);
  for (const [name, file] of entries) {
    if (await port.launchctlLoad(file)) io.out(`✓ Loaded ${name} service`);
    else io.out(`⚠ Could not load ${name} service — it may already be loaded`);
  }
  io.out("");
  io.out("▸ Services will auto-start on next login");
  io.out(`▸ View logs: tail -f ${paths.logDir}/*.log`);
  io.out("▸ Uninstall: shipwright launchd uninstall");
  await port.recordEvent("launchd.install", {
    os: "macos",
    connect: String(Boolean(plists.connect)),
  });
  return 0;
}

async function uninstallMacos(port: SupervisorPort, io: LaunchdIO): Promise<number> {
  const paths = port.paths();
  io.out("▸ Uninstalling launchd agents...");
  for (const svc of MACOS_SERVICES) {
    const file = plistPath(paths, svc.label);
    if (!port.fileExists(file)) continue;
    const ok = await port.launchctlUnload(file);
    io.out(
      ok
        ? `✓ Unloaded ${svc.key} service`
        : `⚠ Could not unload ${svc.key} service — it may not be loaded`,
    );
    port.removeFile(file);
    io.out(`✓ Removed ${svc.key} plist`);
  }
  io.out("");
  io.out("✓ Uninstalled all launchd agents");
  await port.recordEvent("launchd.uninstall", { os: "macos" });
  return 0;
}

async function statusMacos(port: SupervisorPort, io: LaunchdIO): Promise<number> {
  const paths = port.paths();
  const listOut = await port.launchctlList();
  io.out("");
  io.out("Launchd Services");
  io.out("════════════════════════════════════════════");
  io.out("");
  for (const svc of MACOS_SERVICES) {
    const loaded = listOut.includes(svc.label);
    io.out(`  ${loaded ? "●" : "○"} ${svc.title} service is ${loaded ? "loaded" : "not loaded"}`);
  }
  io.out("");
  io.out(`  Logs: ${paths.logDir}`);
  io.out("");
  const daemonLog = `${paths.logDir}/daemon.stdout.log`;
  if (port.fileExists(daemonLog)) {
    io.out("Recent daemon logs:");
    for (const line of port.tailFileLines(daemonLog, 3)) io.out(`    ${line}`);
    io.out("");
  }
  return 0;
}

export async function runLaunchd(
  args: readonly string[],
  port: SupervisorPort,
  io: LaunchdIO,
  version: string,
): Promise<number> {
  const parsed = parseLaunchdArgs(args);
  const { os, rawOs } = port.detectOs();
  if (parsed.kind === "help") {
    io.out(renderLaunchdHelp(version, os));
    return 0;
  }
  if (parsed.kind === "unknown") {
    io.err(`✗ Unknown command: ${parsed.raw}`);
    io.out("");
    io.out(renderLaunchdHelp(version, os));
    return 1;
  }
  if (parsed.kind === "logs") return runLinuxLogs(port, io, parsed.service);
  if (os === "unknown") {
    io.err(`✗ Unsupported OS type: ${rawOs}`);
    return 1;
  }
  if (parsed.kind === "install") {
    return os === "macos" ? installMacos(port, io) : installLinux(port, io);
  }
  if (parsed.kind === "uninstall") {
    return os === "macos" ? uninstallMacos(port, io) : uninstallLinux(port, io);
  }
  return os === "macos" ? statusMacos(port, io) : statusLinux(port, io);
}
