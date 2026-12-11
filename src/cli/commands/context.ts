import { runContextCommand } from "../../contexts/delivery";
import type { Command } from "../command";

export const contextCommand: Command = {
  name: "context",
  aliases: [],
  summary: "Context gathering engine for pipeline stages (patterns, hotspots, memory, guidance)",
  usage: 'shipwright context <gather|show|clear|help> [--goal "..." | --issue N] [--stage stage]',
  async run(args, ctx) {
    return runContextCommand(args, ctx.context(), ctx.io);
  },
};
