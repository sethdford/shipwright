import { runSession } from "../../contexts/teams";
import type { Command } from "../command";

export const sessionCommand: Command = {
  name: "session",
  aliases: [],
  summary: "Launch and manage tmux Claude Code agent team sessions",
  usage: "shipwright session [name] [--template <name>] [--goal <text>] [--no-launch] [--dry-run]",
  run(args, ctx) {
    return runSession(args, ctx.workspace(), ctx.io);
  },
};
