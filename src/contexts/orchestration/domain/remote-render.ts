/** Output renderers for `shipwright remote`. */
import type { MachineEntry, MachineHealthRow } from "./remote";

export function renderMachineListTable(machines: readonly MachineEntry[]): string {
  const lines = [
    "",
    "━━━ Registered Machines ━━━",
    "",
    `  ${"NAME".padEnd(16)} ${"HOST".padEnd(20)} ${"ROLE".padEnd(8)} ${"WORKERS".padEnd(8)} REGISTERED`,
    `  ${"─".repeat(76)}`,
  ];
  for (const m of machines) {
    const ts = (m.registered_at ?? "").slice(0, 19).replace("T", " ");
    lines.push(
      `  ${m.name.padEnd(16)} ${m.host.padEnd(20)} ${m.role.padEnd(8)} ${String(m.max_workers).padEnd(8)} ${ts}`,
    );
  }
  lines.push("", `  ${machines.length} machine(s) registered`, "");
  return lines.join("\n");
}

export function renderMachineHealthTable(
  rows: readonly MachineHealthRow[],
  nowLabel: string,
): string {
  let online = 0;
  let degraded = 0;
  let offline = 0;
  const lines = [
    "",
    "━━━ Machine Health Status ━━━",
    `  ${nowLabel}`,
    "",
    `  ${"NAME".padEnd(16)} ${"HOST".padEnd(20)} ${"STATUS".padEnd(10)} ${"WORKERS".padEnd(10)} HEARTBEATS`,
    `  ${"─".repeat(70)}`,
  ];
  for (const r of rows) {
    if (r.status === "online") online++;
    else if (r.status === "no-daemon") degraded++;
    else offline++;
    const workers = `${r.activeWorkers}/${r.machine.max_workers}`;
    lines.push(
      `  ${r.machine.name.padEnd(16)} ${r.machine.host.padEnd(20)} ● ${r.status.padEnd(8)} ${workers.padEnd(10)} ${r.heartbeats}`,
    );
  }
  lines.push("", `  ● ${online} online  ● ${degraded} degraded  ● ${offline} offline`, "");
  return lines.join("\n");
}

export function renderRemoteHelp(version: string): string {
  return [
    "",
    `━━━ shipwright remote v${version} ━━━`,
    "",
    "USAGE",
    "  shipwright remote <command> [options]",
    "",
    "COMMANDS",
    "  add <name>    Register a machine",
    "  remove <name> Remove a machine from registry",
    "  list          Show registered machines",
    "  status        Health check all machines",
    "  deploy <name> Deploy shipwright to a remote machine",
    "  help          Show this help",
    "",
    "ADD OPTIONS",
    "  --host <host>           Hostname or IP (required)",
    "  --user <user>           SSH user for remote machines",
    "  --path <path>           Shipwright install path on machine (required)",
    "  --max-workers <N>       Maximum worker count (default: 4)",
    "  --role <primary|worker> Machine role (default: worker)",
    "",
    "REMOVE OPTIONS",
    "  --stop-daemon           Stop remote daemon before removing",
    "",
    "EXAMPLES",
    "  shipwright remote add dev-laptop --host localhost --path /Users/seth/shipwright --role primary",
    "  shipwright remote add build-srv --host 192.168.1.100 --user seth --path /home/seth/shipwright --max-workers 8",
    "  shipwright remote list",
    "  shipwright remote status",
    "  shipwright remote deploy build-srv",
    "  shipwright remote remove build-srv --stop-daemon",
    "",
  ].join("\n");
}
