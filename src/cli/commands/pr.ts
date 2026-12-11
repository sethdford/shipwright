import { runPrCommand } from "../../contexts/integrations";
import type { Command } from "../command";

export const prCommand: Command = {
  name: "pr",
  aliases: [],
  summary: "Autonomous PR lifecycle management (review, merge, cleanup, status, patrol)",
  usage: "shipwright pr <review|merge|cleanup|status|patrol|help> [number]",
  async run(args, ctx) {
    return runPrCommand(args, ctx.pr(), ctx.io);
  },
};
