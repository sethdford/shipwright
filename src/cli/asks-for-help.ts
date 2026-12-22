const HELP = new Set(["help", "--help", "-h"]);

/** For commands whose arguments start with a flag, so that `--help` could be read as input. */
export const asksForHelp = (args: readonly string[]): boolean => HELP.has(args[0] ?? "");
