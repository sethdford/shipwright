/** Thin CLI command for `shipwright pr` (autonomous PR lifecycle management). */
import { parsePrArgs, runPrLifecycle } from "../../contexts/integrations";
import type { Command } from "../command";

export const prCommand: Command = {
  name: "pr",
  aliases: [],
  summary: "Autonomous PR lifecycle management (review, merge, cleanup, status, patrol)",
  usage: "shipwright pr <review|merge|cleanup|status|patrol|help> [pr-number]",
  async run(args, ctx) {
    return runPrLifecycle(parsePrArgs(args), ctx.pr(), ctx.io);
  },
};
