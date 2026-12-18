/** Linux systemd user service management for `shipwright launchd`. */
import { LINUX_SERVICES, renderSystemdUnit, type SupervisorServicePaths } from "../domain/launchd";
import type { LaunchdIO, SupervisorPort } from "../launchd-ports";

const unitPath = (paths: SupervisorServicePaths, unit: string) => `${paths.systemdUserDir}/${unit}`;

function writeLinuxConnectUnit(
  port: SupervisorPort,
  io: LaunchdIO,
  paths: SupervisorServicePaths,
  swBin: string,
): boolean {
  if (!port.fileExists(paths.teamConfigPath)) {
    io.out(`▸ Skipping connect service — ${paths.teamConfigPath} not found`);
    return false;
  }
  const connectUnit = unitPath(paths, "shipwright-connect.service");
  port.writeServiceFile(
    connectUnit,
    renderSystemdUnit({
      unitName: "shipwright-connect",
      description: "Shipwright Connect - Team Sync Service",
      execStart: `env -u CLAUDECODE ${swBin} connect start`,
    }),
  );
  io.out(`✓ Created connect service: ${connectUnit}`);
  return true;
}

function writeLinuxUnits(
  port: SupervisorPort,
  io: LaunchdIO,
  paths: SupervisorServicePaths,
  swBin: string,
  bunBin: string,
): boolean {
  const daemonUnit = unitPath(paths, "shipwright-daemon.service");
  port.writeServiceFile(
    daemonUnit,
    renderSystemdUnit({
      unitName: "shipwright-daemon",
      description: "Shipwright Daemon - Autonomous Issue Processor",
      execStart: `env -u CLAUDECODE ${swBin} daemon start --detach`,
    }),
  );
  io.out(`✓ Created daemon service: ${daemonUnit}`);

  const serverFile = `${paths.repoDir}/dashboard/server.ts`;
  if (!port.fileExists(serverFile)) {
    io.out(
      `⚠ server.ts not found at ${serverFile} — dashboard service will reference a missing file`,
    );
  }
  const dashUnit = unitPath(paths, "shipwright-dashboard.service");
  port.writeServiceFile(
    dashUnit,
    renderSystemdUnit({
      unitName: "shipwright-dashboard",
      description: "Shipwright Dashboard - Real-time Team Status",
      execStart: `${bunBin} run ${serverFile}`,
    }),
  );
  io.out(`✓ Created dashboard service: ${dashUnit}`);
  return writeLinuxConnectUnit(port, io, paths, swBin);
}

export async function installLinux(port: SupervisorPort, io: LaunchdIO): Promise<number> {
  const paths = port.paths();
  io.out("▸ Installing systemd user services...");
  port.ensureDir(paths.systemdUserDir);
  port.ensureDir(paths.logDir);

  const swBin = await port.resolveSwBinary();
  if (!swBin) {
    io.err("✗ Could not find 'sw' binary — make sure Shipwright is installed");
    return 1;
  }
  const bunBin = await port.resolveBunBinary();
  const hasConnect = writeLinuxUnits(port, io, paths, swBin, bunBin);
  const units = LINUX_SERVICES.filter((s) => s.key !== "connect" || hasConnect);

  io.out("▸ Enabling systemd user services...");
  for (const svc of units) {
    const ok = await port.systemctlUser(["enable", svc.unit]);
    io.out(ok ? `✓ Enabled ${svc.key} service` : `⚠ Could not enable ${svc.key} service`);
  }
  io.out("▸ Starting systemd user services...");
  for (const svc of units) {
    const ok = await port.systemctlUser(["start", svc.unit]);
    if (ok) io.out(`✓ Started ${svc.key} service`);
    else if (svc.key === "daemon") {
      io.out(
        "⚠ Could not start daemon service — enable user lingering first: loginctl enable-linger",
      );
    } else io.out(`⚠ Could not start ${svc.key} service`);
  }
  io.out("");
  io.out("▸ Services will auto-start on next login (with systemd lingering enabled)");
  io.out("▸ Enable lingering: loginctl enable-linger");
  io.out("▸ View logs: journalctl --user -u shipwright-daemon -f");
  io.out("▸ View all logs: journalctl --user -u shipwright-* -f");
  io.out("▸ Uninstall: shipwright launchd uninstall");
  await port.recordEvent("launchd.install", { os: "linux", connect: String(hasConnect) });
  return 0;
}

export async function uninstallLinux(port: SupervisorPort, io: LaunchdIO): Promise<number> {
  const paths = port.paths();
  io.out("▸ Uninstalling systemd user services...");
  for (const svc of LINUX_SERVICES) {
    if (await port.systemctlUser(["is-active", "--quiet", svc.unit])) {
      const ok = await port.systemctlUser(["stop", svc.unit]);
      io.out(ok ? `✓ Stopped ${svc.key} service` : `⚠ Could not stop ${svc.key} service`);
    }
    if (await port.systemctlUser(["is-enabled", "--quiet", svc.unit])) {
      const ok = await port.systemctlUser(["disable", svc.unit]);
      io.out(ok ? `✓ Disabled ${svc.key} service` : `⚠ Could not disable ${svc.key} service`);
    }
    const file = unitPath(paths, svc.unit);
    if (port.fileExists(file)) {
      port.removeFile(file);
      io.out(`✓ Removed ${svc.key} service file`);
    }
  }
  if (await port.systemctlUser(["daemon-reload"])) io.out("✓ Reloaded systemd user daemon");
  io.out("");
  io.out("✓ Uninstalled all systemd user services");
  await port.recordEvent("launchd.uninstall", { os: "linux" });
  return 0;
}

export async function statusLinux(port: SupervisorPort, io: LaunchdIO): Promise<number> {
  const paths = port.paths();
  io.out("");
  io.out("Systemd User Services");
  io.out("════════════════════════════════════════════");
  io.out("");
  for (const svc of LINUX_SERVICES) {
    const active = await port.systemctlUser(["is-active", "--quiet", svc.unit]);
    io.out(`  ${active ? "●" : "○"} ${svc.title} service is ${active ? "running" : "not running"}`);
  }
  io.out("");
  io.out(`  Services: ${paths.systemdUserDir}`);
  io.out("  Logs: journalctl --user");
  io.out("");
  if (await port.hasJournalctl()) {
    io.out("Recent daemon logs:");
    for (const line of await port.recentJournalLines("shipwright-daemon.service", 3)) {
      io.out(`    ${line}`);
    }
    io.out("");
  }
  return 0;
}

export async function runLinuxLogs(
  port: SupervisorPort,
  io: LaunchdIO,
  service: string,
): Promise<number> {
  if (port.detectOs().os !== "linux") {
    io.err("✗ logs command is only available on Linux (systemd)");
    return 1;
  }
  if (!(await port.systemctlUser(["is-active", "--quiet", service]))) {
    io.out(`⚠ Service ${service} is not running`);
  }
  io.out("");
  io.out(`▸ Tailing logs for ${service} (Ctrl-C to stop)...`);
  io.out("");
  return port.tailJournal(service);
}
