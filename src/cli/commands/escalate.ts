import { runEscalate } from "../../contexts/intelligence";
import type { Command } from "../command";

export const escalateCommand: Command = {
  name: "escalate",
  aliases: [],
  summary: "Risk-calibrated Dim-Factory autonomy scorer and 30-second human decision brief",
  usage:
    "shipwright escalate <assess|brief|help> [--title STR] [--files N] [--lines N] [--protected] [--ambiguity STR] [--formal] [--twin] [--signed] [--unsafe] [--json]",
  run(args, ctx) {
    return runEscalate(args, ctx.io);
  },
};
