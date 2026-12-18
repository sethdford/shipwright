/** Thin CLI command for `shipwright reaper` (automatic tmux pane cleanup). */
import { parseReaperArgs, runReaper } from "../../contexts/teams";
import type { Command } from "../command";

export const reaperCommand: Command = {
  name: "reaper",
  aliases: [],
  summary: "Automatic tmux pane and orphaned team directory cleanup",
  usage:
    "shipwright reaper [--watch] [--dry-run] [--verbose] [--interval <sec>] [--grace-period <sec>] [--log-file <path>]",
  async run(args, ctx) {
    return runReaper(parseReaperArgs(args), ctx.reaper(), ctx.io);
  },
};
