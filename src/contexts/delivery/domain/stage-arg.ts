/** The rule for a stage name that `checkpoint` is given: it becomes part of a path. */
import { parseFlag } from "./checkpoint-args";

const STAGE_NAME = /^[A-Za-z0-9_-]+$/;

/**
 * The stage name a subcommand was given that must be refused, or undefined when there is none.
 * `restore-context` also takes it bare, as its first argument.
 */
export function unsafeStageArg(cmd: string, args: readonly string[]): string | undefined {
  const bare = cmd === "restore-context" ? args[0] : undefined;
  const stage = parseFlag(args, "--stage") ?? bare;
  return stage === undefined || STAGE_NAME.test(stage) ? undefined : stage;
}
