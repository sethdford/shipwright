import { runDiscovery } from "../../contexts/learning";
import type { Command } from "../command";

export const discoveryCommand: Command = {
  name: "discovery",
  aliases: [],
  summary: "Cross-pipeline discovery broadcast, query and memory promotion",
  usage:
    "shipwright discovery <broadcast|query|inject|status|clean|prioritize|score|acknowledge|help>",
  run(args, ctx) {
    return runDiscovery(args, ctx.workspace(), ctx.io);
  },
};
