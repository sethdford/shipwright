import { parseLoopArgs, renderLoopHelp, runLoop } from "../../contexts/delivery";
import type { Command, CommandContext } from "../command";

export const loopCommand: Command = {
  name: "loop",
  aliases: [],
  summary: "Continuous autonomous Claude Code agent loop until goal & tests pass",
  usage: "shipwright loop <goal> [--max-iterations N] [--test-cmd CMD] [--resume]",
  moreFlags: ["--session-continuity", "--no-session-continuity"],
  async run(args: readonly string[], ctx: CommandContext): Promise<number> {
    const parsed = parseLoopArgs(args, ctx.env);
    if (!parsed.ok) {
      ctx.io.err(`✗ ${parsed.error}`);
      return 1;
    }
    if (parsed.value.kind === "help") {
      ctx.io.out(renderLoopHelp(ctx.version));
      return 0;
    }
    const res = await runLoop(parsed.value.options, ctx.loop(), (line) => ctx.io.out(line));
    if (!res.ok) {
      ctx.io.err(`✗ ${res.error.message}`);
      return 1;
    }
    return res.value.exitCode;
  },
};
