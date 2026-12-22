import { runDocs } from "../../contexts/platform";
import type { Command } from "../command";

export const docsCommand: Command = {
  name: "docs",
  aliases: [],
  summary: "Synchronize and check AUTO-generated markdown documentation sections",
  usage: "shipwright docs <sync|check|report|help>",
  notBuilt: {
    wiki: "Push the files to the wiki repository with git.",
  },
  run(args, ctx) {
    return runDocs(args, ctx.workspace(), ctx.io);
  },
};
