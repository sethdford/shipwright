/** Thin CLI command for `shipwright optimize`. */
import { runCrystallizeCommand, runOptimize } from "../../contexts/learning";
import type { Command } from "../command";

export const optimizeCommand: Command = {
  name: "optimize",
  aliases: ["self-optimize"],
  summary:
    "Self-tuning optimization loop for template weights, iteration models, context efficiency, and workflow crystallization",
  usage:
    "shipwright optimize <analyze-outcome|tune|report|quality-index|context-efficiency|crystallize|help>",
  moreFlags: ["--demo", "--file <path>", "--emit-ts", "--json"],
  needs: {
    "analyze-outcome": ["<state-file>"],
    crystallize: ["--file|--demo"],
  },
  notBuilt: {
    "ingest-retro": "Use `optimize tune`, which reads the recorded outcomes.",
    "evolve-memory": "Use `shipwright memory` to review and prune lessons.",
  },
  async run(args, ctx) {
    if (args[0] === "crystallize") {
      return runCrystallizeCommand(args.slice(1), ctx.workspace(), ctx.io);
    }
    return runOptimize(args, ctx.optimize(), {
      out: (line) => ctx.io.out(`${line}\n`),
      err: (line) => ctx.io.err(`${line}\n`),
    });
  },
};
