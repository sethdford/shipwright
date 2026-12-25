import { err, ok, type Result } from "../../../shared/kernel/result";

export type DaemonSubcommand =
  "start" | "stop" | "status" | "init" | "logs" | "metrics" | "triage" | "patrol" | "help";

export interface DaemonCliOptions {
  readonly subcommand: DaemonSubcommand;
  readonly configPath?: string;
  /** `owner/name`: the daemon of this repository, next to those of others. */
  readonly repo?: string;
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
  repo?: string;
  detach: boolean;
  follow: boolean;
  noGithub: boolean;
  json: boolean;
  periodDays: number;
  once: boolean;
  dryRun: boolean;
}

/** A name as `git remote` tells it, or a folder's. It becomes part of paths, so it never climbs. */
const REPO_NAME = /^\w[\w.-]*(?:\/\w[\w.-]*)?$/;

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

function applyBooleanFlag(arg: string, state: MutableCliOptions): void {
  if (arg === "--help" || arg === "-h") state.subcommand = "help";
  else if (arg === "--detach" || arg === "-d") state.detach = true;
  else if (arg === "--follow" || arg === "-f") state.follow = true;
  else if (arg === "--no-github") state.noGithub = true;
  else if (arg === "--json") state.json = true;
  else if (arg === "--once") state.once = true;
  else if (arg === "--dry-run") state.dryRun = true;
}

function parseFlags(
  rest: readonly string[],
  state: MutableCliOptions,
): Result<DaemonCliOptions, string> {
  // `--config=x` and `--config x` mean the same.
  const words = rest.flatMap((arg) => {
    const [, name, value] = /^(--config|--period|--repo)=(.*)$/s.exec(arg) ?? [];
    return name === undefined ? [arg] : [name, value];
  });
  for (let i = 0; i < words.length; i++) {
    const arg = words[i] ?? "";
    if (arg === "--config") {
      state.configPath = words[++i];
      if (!state.configPath) return err("--config requires a path");
    } else if (arg === "--period") {
      const period = parsePositiveInt(words[++i], "--period");
      if (!period.ok) return period;
      state.periodDays = period.value;
    } else if (arg === "--repo") {
      state.repo = words[++i]?.toLowerCase();
      if (!REPO_NAME.test(state.repo ?? "")) return err("--repo requires owner/name");
    } else applyBooleanFlag(arg, state);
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
