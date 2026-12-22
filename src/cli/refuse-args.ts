import type { CliIO, Command, CommandContext } from "./command";

const FLAG = /^--[a-z][a-z0-9-]*$/i;
const DOCUMENTED =
  /(--[a-z][a-z0-9-]*)((?:[ =](?:<[^>]+>|\[?[A-Z][A-Z0-9_]*\b|"|\.\.\.|[a-z][\w./-]*))?)/gi;

/** The flags a text documents, and whether each one is followed by a value (`--input <path>`). */
function documentedFlags(text: string): Map<string, boolean> {
  const flags = new Map<string, boolean>();
  for (const [, name = "", value] of text.matchAll(DOCUMENTED)) {
    flags.set(name, (flags.get(name) ?? false) || Boolean(value));
  }
  return flags;
}

function firstUnknown(args: readonly string[], known: ReadonlyMap<string, boolean>): string | null {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg === "--") return null;
    const [name = ""] = arg.split("=", 1);
    if (!FLAG.test(name)) continue;
    if (!known.has(name)) return name;
    if (known.get(name) && !arg.includes("=")) i++;
  }
  return null;
}

async function helpText(command: Command, ctx: CommandContext): Promise<string> {
  const lines: string[] = [];
  const io: CliIO = { out: (t) => lines.push(t), err: (t) => lines.push(t) };
  await command.run(["--help"], { ...ctx, io });
  return lines.join("\n");
}

/**
 * Why the command must not run with `args`, or null. What a command documents (its usage,
 * `moreFlags` and `--help`) is what it accepts: a mistyped `--dry-rnu` must stop the command, not
 * run it for real.
 */
export async function refuseArgs(
  command: Command,
  args: readonly string[],
  ctx: CommandContext,
): Promise<string | null> {
  if (command.refusesOwnArgs || args.includes("--help") || args.includes("-h")) return null;
  const [first = "-"] = args;
  if (command.subcommands && !first.startsWith("-") && !command.subcommands.includes(first)) {
    return `unknown argument ${first}`;
  }
  const listed = [command.usage, ...(command.moreFlags ?? []), "--help"].join("\n");
  if (firstUnknown(args, documentedFlags(listed)) === null) return null;
  const all = documentedFlags(`${listed}\n${await helpText(command, ctx)}`);
  const unknown = firstUnknown(args, all);
  return unknown ? `unknown option ${unknown}` : null;
}
