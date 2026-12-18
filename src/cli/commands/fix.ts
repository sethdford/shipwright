import { runFix } from "../../contexts/orchestration";
import type { Command, CommandContext } from "../command";

export const fixCommand: Command = {
  name: "fix",
  aliases: [],
  summary: "Apply a goal across multiple repositories in parallel",
  usage: 'shipwright fix "<goal>" --repos dir1,dir2 [options]',
  async run(args: readonly string[], ctx: CommandContext): Promise<number> {
    return runFix(args, ctx.fix(), ctx.io);
  },
};
