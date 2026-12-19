import { runDocs } from "../../contexts/platform";
import type { Command } from "../command";

export const docsCommand: Command = {
  name: "docs",
  aliases: [],
  summary: "Synchronize and check AUTO-generated markdown documentation sections",
  usage: "shipwright docs <sync|check|wiki|report|help>",
  run(args, ctx) {
    return runDocs(args, ctx.workspace(), ctx.io);
  },
};
