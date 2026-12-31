const HELP = new Set(["help", "--help", "-h"]);

/** For commands whose arguments start with a flag, so that `--help` could be read as input. */
export const asksForHelp = (args: readonly string[]): boolean => HELP.has(args[0] ?? "");

/**
 * Whether `--help` or `-h` stands anywhere before `--`. Such a command line only ever explains: a
 * subcommand that does not know the flag would do its work instead (`memory forget --help`).
 */
export function wantsHelp(args: readonly string[]): boolean {
  const end = args.indexOf("--");
  const own = end < 0 ? args : args.slice(0, end);
  return own.includes("--help") || own.includes("-h");
}
