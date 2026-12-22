/** Pure domain logic for `shipwright remote` (machine registry & remote daemon management). */

export interface MachineEntry {
  readonly name: string;
  readonly host: string;
  readonly role: "primary" | "worker";
  readonly ssh_user: string | null;
  readonly shipwright_path: string;
  readonly max_workers: number;
  readonly registered_at: string;
}

export interface MachinesRegistry {
  readonly machines: readonly MachineEntry[];
}

export interface RemoteOptions {
  readonly host: string;
  readonly user: string;
  readonly path: string;
  readonly maxWorkers: string;
  readonly role: string;
  readonly stopDaemon: boolean;
  readonly json: boolean;
}

export type RemoteCommand =
  | { readonly kind: "add"; readonly name: string; readonly opts: RemoteOptions }
  | { readonly kind: "remove"; readonly name: string; readonly stopDaemon: boolean }
  | { readonly kind: "list"; readonly json: boolean }
  | { readonly kind: "status" }
  | { readonly kind: "deploy"; readonly name: string }
  | { readonly kind: "help" }
  | { readonly kind: "unknown-option"; readonly option: string }
  | { readonly kind: "unknown"; readonly raw: string };

export interface MachineHealthRow {
  readonly machine: MachineEntry;
  readonly status: "online" | "no-daemon" | "offline";
  readonly activeWorkers: number;
  readonly heartbeats: number;
}

export function isLocalhost(host: string): boolean {
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

type ValueKey = "host" | "user" | "path" | "maxWorkers" | "role";
const VALUE_FLAGS: Readonly<Record<string, ValueKey>> = {
  "--host": "host",
  "--user": "user",
  "--path": "path",
  "--max-workers": "maxWorkers",
  "--role": "role",
};

function parseRemoteFlags(rest: readonly string[]): {
  opts: RemoteOptions;
  positionals: string[];
  helpRequested: boolean;
  unknownOption: string | null;
} {
  const vals: Record<ValueKey, string> = { host: "", user: "", path: "", maxWorkers: "", role: "" };
  let stopDaemon = false;
  let json = false;
  let helpRequested = false;
  const positionals: string[] = [];

  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] ?? "";
    const eqIdx = a.indexOf("=");
    const flagName = eqIdx > 0 ? a.slice(0, eqIdx) : a;
    const key = VALUE_FLAGS[flagName];
    if (key) {
      vals[key] = eqIdx > 0 ? a.slice(eqIdx + 1) : (rest[++i] ?? "");
    } else if (a === "--stop-daemon") stopDaemon = true;
    else if (a === "--json") json = true;
    else if (a === "--help" || a === "-h") helpRequested = true;
    else if (a.startsWith("-")) {
      return {
        opts: { ...vals, stopDaemon, json },
        positionals,
        helpRequested: false,
        unknownOption: a,
      };
    } else positionals.push(a);
  }
  return { opts: { ...vals, stopDaemon, json }, positionals, helpRequested, unknownOption: null };
}

export function parseRemoteArgs(args: readonly string[]): RemoteCommand {
  const sub = args[0] ?? "help";
  const parsed = parseRemoteFlags(args.slice(1));
  if (parsed.unknownOption) return { kind: "unknown-option", option: parsed.unknownOption };
  if (parsed.helpRequested || sub === "help" || sub === "--help" || sub === "-h") {
    return { kind: "help" };
  }
  const name = parsed.positionals[0] ?? "";
  switch (sub) {
    case "add":
      return { kind: "add", name, opts: parsed.opts };
    case "remove":
    case "rm":
      return { kind: "remove", name, stopDaemon: parsed.opts.stopDaemon };
    case "list":
    case "ls":
      return { kind: "list", json: parsed.opts.json };
    case "status":
      return { kind: "status" };
    case "deploy":
      return { kind: "deploy", name };
    default:
      return { kind: "unknown", raw: sub };
  }
}

/** A name that starts with a dash would be read by ssh as an option. */
const SSH_NAME = /^[\w:][\w.:%-]*$/;

export function validateAddMachine(
  name: string,
  opts: RemoteOptions,
):
  | { ok: true; role: "primary" | "worker"; maxWorkers: number }
  | { ok: false; error: string; showUsage?: boolean } {
  if (!name) return { ok: false, error: "Machine name is required", showUsage: true };
  if (!opts.host) return { ok: false, error: "Host is required (--host)" };
  if (!SSH_NAME.test(opts.host)) return { ok: false, error: `Not a host name: ${opts.host}` };
  if (opts.user && !SSH_NAME.test(opts.user)) {
    return { ok: false, error: `Not a user name: ${opts.user}` };
  }
  if (!opts.path) return { ok: false, error: "Shipwright path is required (--path)" };
  const role = opts.role || "worker";
  if (role !== "primary" && role !== "worker") {
    return { ok: false, error: `Role must be 'primary' or 'worker', got: ${role}` };
  }
  const maxStr = opts.maxWorkers || "4";
  if (!/^[1-9]\d*$/.test(maxStr)) {
    return { ok: false, error: `max-workers must be a positive integer, got: ${maxStr}` };
  }
  return { ok: true, role, maxWorkers: Number(maxStr) };
}

export function parseMachinesRegistry(raw: string): MachinesRegistry | null {
  try {
    const parsed = JSON.parse(raw) as { machines?: unknown };
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.machines)) return null;
    return { machines: parsed.machines as MachineEntry[] };
  } catch {
    return null;
  }
}

export function serializeMachinesRegistry(registry: MachinesRegistry): string {
  return `${JSON.stringify(registry, null, 2)}\n`;
}

export function findMachine(registry: MachinesRegistry, name: string): MachineEntry | undefined {
  return registry.machines.find((m) => m.name === name);
}

export function addMachineToRegistry(
  registry: MachinesRegistry,
  entry: MachineEntry,
): MachinesRegistry {
  return { machines: [...registry.machines, entry] };
}

export function removeMachineFromRegistry(
  registry: MachinesRegistry,
  name: string,
): MachinesRegistry {
  return { machines: registry.machines.filter((m) => m.name !== name) };
}

export function parseHealthOutput(raw: string): {
  readonly status: "online" | "no-daemon" | "offline";
  readonly activeWorkers: number;
  readonly heartbeats: number;
} {
  const [daemonPid = "error", hbStr = "0", activeStr = "0"] = raw.trim().split("|");
  const heartbeats = /^\d+$/.test(hbStr) ? Number(hbStr) : 0;
  const activeWorkers = /^\d+$/.test(activeStr) ? Number(activeStr) : 0;
  if (daemonPid === "error") return { status: "offline", activeWorkers, heartbeats };
  if (daemonPid === "none") {
    return { status: "no-daemon", activeWorkers, heartbeats };
  }
  return { status: "online", activeWorkers, heartbeats };
}
