import { runInit } from "../../contexts/platform";
import type { Command } from "../command";

export const initCommand: Command = {
  name: "init",
  aliases: [],
  summary: "Bootstrap Claude Code settings, hooks, templates, and tmux workspace",
  usage: "shipwright init [--no-claude-md] [--repair]",
  subcommands: ["help"],
  run(args, ctx) {
    return runInit(args, ctx.workspace(), ctx.io);
  },
};
