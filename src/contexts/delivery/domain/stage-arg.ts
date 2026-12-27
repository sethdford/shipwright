/** The options `checkpoint` reads, and the rule for a stage name, which becomes part of a path. */
const STAGE_NAME = /^[A-Za-z0-9_-]+$/;

export function parseFlag(args: readonly string[], name: string): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === name && args[i + 1] !== undefined) return args[i + 1];
    if (a.startsWith(`${name}=`)) return a.slice(name.length + 1);
  }
  return undefined;
}

/**
 * The stage name a subcommand was given that must be refused, or undefined when there is none.
 * `restore-context` also takes it bare, as its first argument.
 */
export function unsafeStageArg(cmd: string, args: readonly string[]): string | undefined {
  const bare = cmd === "restore-context" ? args[0] : undefined;
  const stage = parseFlag(args, "--stage") ?? bare;
  return stage === undefined || STAGE_NAME.test(stage) ? undefined : stage;
}
