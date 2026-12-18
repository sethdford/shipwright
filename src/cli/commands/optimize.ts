/** Thin CLI command for `shipwright optimize`. */
import { runOptimize } from "../../contexts/learning";
import type { Command } from "../command";

export const optimizeCommand: Command = {
  name: "optimize",
  aliases: ["self-optimize"],
  summary:
    "Self-tuning optimization loop for template weights, iteration models, and context efficiency",
  usage:
    "shipwright optimize <analyze-outcome|tune|report|quality-index|ingest-retro|evolve-memory|context-efficiency|help>",
  async run(args, ctx) {
    return runOptimize(args, ctx.optimize(), {
      out: (line) => ctx.io.out(`${line}\n`),
      err: (line) => ctx.io.err(`${line}\n`),
    });
  },
};
