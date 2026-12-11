import { err, ok, type Result } from "../../../shared/kernel/result";

export type DaemonSubcommand =
  | "start"
  | "stop"
  | "status"
  | "init"
  | "logs"
  | "metrics"
  | "triage"
  | "patrol"
  | "help";

export interface DaemonCliOptions {
  readonly subcommand: DaemonSubcommand;
  readonly configPath?: string;
  readonly detach: boolean;
  readonly follow: boolean;
  readonly noGithub: boolean;
  readonly json: boolean;
  readonly periodDays: number;
  readonly once: boolean;
  readonly dryRun: boolean;
}

interface MutableCliOptions {
  subcommand: DaemonSubcommand;
  configPath?: string;
  detach: boolean;
  follow: boolean;
  noGithub: boolean;
  json: boolean;
  periodDays: number;
  once: boolean;
  dryRun: boolean;
}

const KNOWN_SUBCOMMANDS = new Set<string>([
  "start",
  "stop",
  "status",
  "init",
  "logs",
  "metrics",
  "triage",
  "patrol",
  "help",
]);

function defaultOptions(subcommand: DaemonSubcommand): MutableCliOptions {
  return {
    subcommand,
    detach: false,
    follow: false,
    noGithub: false,
    json: false,
    periodDays: 7,
    once: false,
    dryRun: false,
  };
}

function parsePositiveInt(raw: string | undefined, flag: string): Result<number, string> {
  const n = Number.parseInt(raw ?? "", 10);
  return Number.isFinite(n) && n > 0 ? ok(n) : err(`${flag} requires a positive integer`);
}

function applyBooleanFlag(arg: string, state: MutableCliOptions): boolean {
  if (arg === "--help" || arg === "-h") state.subcommand = "help";
  else if (arg === "--detach" || arg === "-d") state.detach = true;
  else if (arg === "--follow" || arg === "-f") state.follow = true;
  else if (arg === "--no-github") state.noGithub = true;
  else if (arg === "--json") state.json = true;
  else if (arg === "--once") state.once = true;
  else if (arg === "--dry-run") state.dryRun = true;
  else return false;
  return true;
}

function parseFlags(
  rest: readonly string[],
  state: MutableCliOptions,
): Result<DaemonCliOptions, string> {
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i] ?? "";
    if (applyBooleanFlag(arg, state)) continue;
    if (arg === "--config") {
      const next = rest[++i];
      if (!next) return err("--config requires a path");
      state.configPath = next;
    } else if (arg.startsWith("--config=")) {
      state.configPath = arg.slice("--config=".length);
    } else if (arg === "--period" || arg.startsWith("--period=")) {
      const raw = arg === "--period" ? rest[++i] : arg.slice("--period=".length);
      const p = parsePositiveInt(raw, "--period");
      if (!p.ok) return p;
      state.periodDays = p.value;
    }
  }
  return ok(state);
}

/** Pure CLI argument parser for `shipwright daemon <subcommand> [options]`. */
export function parseDaemonArgs(args: readonly string[]): Result<DaemonCliOptions, string> {
  const first = args[0];
  if (first === undefined || first === "--help" || first === "-h" || first === "help") {
    return ok(defaultOptions("help"));
  }
  if (!KNOWN_SUBCOMMANDS.has(first)) return err(`Unknown command: ${first}`);
  return parseFlags(args.slice(1), defaultOptions(first as DaemonSubcommand));
}
