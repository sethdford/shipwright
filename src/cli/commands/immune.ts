import { runImmune } from "../../contexts/governance";
import type { Command } from "../command";

export const immuneCommand: Command = {
  name: "immune",
  aliases: [],
  summary:
    "Anti-Entropy Architectural Immune System — mine prose rules to ast-grep & score repo entropy",
  usage:
    "shipwright immune <entropy|scan|synthesize-rule> [--file PATH] [--id ID --pattern PAT --message MSG] [--json]",
  subcommands: ["entropy", "scan", "synthesize-rule", "help"],
  run(args, ctx) {
    return runImmune(args, ctx.workspace(), ctx.io);
  },
};
