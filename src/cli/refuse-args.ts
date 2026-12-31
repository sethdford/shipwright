import { err, ok, type Result } from "../shared/kernel/result";
import { wantsHelp } from "./asks-for-help";
import type { CliIO, Command, CommandContext } from "./command";

const FLAG = /^--[a-z][a-z0-9-]*$/i;
/** What can follow a flag as its value: `<path>`, `N` or `[N`, `1..10`, a quote, `...`, a sample. */
const VALUE = String.raw`(?:<[^>]+>|\[?[a-z]\w*\b|"|\.\.\.|[a-z][\w./-]*|\d[\w.]*)`;
const DOCUMENTED = new RegExp(`(--[a-z][a-z0-9-]*)((?:[ =]${VALUE})?)`, "gi");
/**
 * `--files N`, `--error-pct <n>`, `--chaos-rate <0..1>`, but not a list (`--samples N,N,...`) or a
 * model name (`--model M`).
 */
const NUMBER = /(--[a-z][a-z0-9-]*)[ =](?:<n>|<?\d+\.\.\d+>?|MS|N|PCT)(?![^\s\])|])/g;

/** The flags a text documents, and whether each one is followed by a value (`--input <path>`). */
function documentedFlags(text: string): Map<string, boolean> {
  const flags = new Map<string, boolean>();
  for (const [, name = "", value] of text.matchAll(DOCUMENTED)) {
    flags.set(name, (flags.get(name) ?? false) || Boolean(value));
  }
  return flags;
}

interface ParsedArgs {
  /** The same arguments with each `--flag=value` as two, which is the form every command reads. */
  readonly args: readonly string[];
  /** Each flag before `--`, with its value when it is documented with one. */
  readonly flags: ReadonlyMap<string, string | undefined>;
  readonly words: readonly string[];
}

function parseArgs(args: readonly string[], known: ReadonlyMap<string, boolean>): ParsedArgs {
  const end = args.indexOf("--");
  const [before, after] = end < 0 ? [args, []] : [args.slice(0, end), args.slice(end)];
  const flags = new Map<string, string | undefined>();
  const words: string[] = [];
  const read: string[] = [];
  let awaiting = "";
  for (const arg of before) {
    const [name = ""] = arg.split("=", 1);
    if (awaiting) {
      flags.set(awaiting, arg);
      read.push(arg);
      awaiting = "";
      continue;
    }
    if (!FLAG.test(name)) {
      words.push(arg);
      read.push(arg);
      continue;
    }
    const takesOne = known.get(name) === true;
    if (takesOne && arg === name) awaiting = name;
    flags.set(name, arg === name ? undefined : arg.slice(name.length + 1));
    read.push(...(takesOne && arg !== name ? [name, arg.slice(name.length + 1)] : [arg]));
  }
  return { flags, words: [...words, ...after.slice(1)], args: [...read, ...after] };
}

async function helpText(command: Command, ctx: CommandContext): Promise<string> {
  const lines: string[] = [];
  const io: CliIO = { out: (t) => lines.push(t), err: (t) => lines.push(t) };
  await command.run(["--help"], { ...ctx, io });
  return lines.join("\n");
}

function notANumber(text: string, { flags }: ParsedArgs): string | null {
  for (const [, name = ""] of text.matchAll(NUMBER)) {
    if (!flags.has(name) || text.includes(`${name} N,N`)) continue;
    const value = flags.get(name) ?? "";
    if (value.trim() === "" || !Number.isFinite(Number(value))) {
      return `${name} needs a number, not "${value}"`;
    }
  }
  return null;
}

function missingInput(sub: string, needs: readonly string[], parsed: ParsedArgs): string | null {
  let word = 0;
  const missing = needs.filter((need) => {
    return !need
      .split("|")
      .some((n) => (n.startsWith("<") ? parsed.words[++word]?.trim() : parsed.flags.has(n)));
  });
  if (missing.length === 0) return null;
  const list = missing.map((need) => need.replaceAll("|", " or ")).join(", ");
  return `nothing was checked or changed: ${sub} needs ${list}`;
}

function refuseSubcommand(command: Command, first: string): string | null {
  const instead = command.notBuilt?.[first];
  if (instead)
    return `${first} is not built yet, so nothing was done. ${instead.replace(/\.$/, "")}`;
  if (!command.subcommands || first.startsWith("-") || command.subcommands.includes(first)) {
    return null;
  }
  return `unknown argument ${first}`;
}

/** A switch takes no value; the few with an optional one document it as `--worktree [=name]`. */
function needlessValue(text: string, known: ReadonlyMap<string, boolean>, parsed: ParsedArgs) {
  return [...parsed.flags].find(
    ([name, value]) => value !== undefined && !known.get(name) && !text.includes(`${name} [=`),
  )?.[0];
}

/**
 * The arguments for `command`, or why it must not run with them. What a command documents (its
 * usage, `moreFlags` and `--help`) is what it accepts: a mistyped `--dry-rnu` must stop the
 * command, not run it for real, and a missing or non-numeric measurement must not be replaced by
 * a default.
 */
export async function checkArgs(
  command: Command,
  args: readonly string[],
  ctx: CommandContext,
): Promise<Result<readonly string[], string>> {
  if (wantsHelp(args)) return ok(["--help"]);
  if (command.refusesOwnArgs) return ok(args);
  const [first = "-"] = args;
  const refused = refuseSubcommand(command, first);
  if (refused) return err(refused);
  const needs = command.needs?.[first] ?? [];
  if (needs.length === 0 && !args.some((arg) => arg.startsWith("--"))) return ok(args);
  const text = [command.usage, ...(command.moreFlags ?? []), await helpText(command, ctx)].join(
    "\n",
  );
  const known = documentedFlags(`${text}\n--help`);
  const parsed = parseArgs(args, known);
  const unknown = [...parsed.flags.keys()].find((name) => !known.has(name));
  if (unknown) return err(`unknown option ${unknown}`);
  const needless = needlessValue(text, known, parsed);
  if (needless) return err(`${needless} takes no value`);
  const problem = notANumber(text, parsed) ?? missingInput(first, needs, parsed);
  return problem ? err(problem) : ok(parsed.args);
}
