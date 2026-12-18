/** Thin CLI command for `shipwright context` (Context Engine for Pipeline Stages). */
import { parseContextArgs, runContextEngine } from "../../contexts/delivery";
import type { Command } from "../command";

export const contextCommand: Command = {
  name: "context",
  aliases: [],
  summary: "Context gathering engine for pipeline stages",
  usage: "shipwright context <gather|show|clear|help> [options]",
  async run(args, ctx) {
    return runContextEngine(parseContextArgs(args), ctx.contextEngine(), ctx.io, ctx.version);
  },
};
