import { runDecide } from "../../contexts/intelligence";
import type { Command } from "../command";

export const decideCommand: Command = {
  name: "decide",
  aliases: [],
  summary: "Autonomous Decision Engine: signal triage, tiers and decision log",
  usage: "shipwright decide <run|status|tiers|candidates|log|halt|resume|help>",
  run(args, ctx) {
    return runDecide(args, ctx.workspace(), ctx.io);
  },
};
