/** Thin CLI command for `shipwright optimize`. */
import { runCrystallizeCommand, runOptimize } from "../../contexts/learning";
import type { Command } from "../command";

export const optimizeCommand: Command = {
  name: "optimize",
  aliases: ["self-optimize"],
  summary:
    "What earlier runs say about the settings, one trial at a time to prove it, and workflow crystallization",
  usage:
    "shipwright optimize <report|tune|propose|trial|quality-index|context-efficiency|crystallize|help>",
  moreFlags: ["--demo", "--file <path>", "--emit-ts", "--json", "--runs <n>", "--write"],
  needs: {
    crystallize: ["--file|--demo"],
  },
  notBuilt: {
    "analyze-outcome": "Every run records its own outcome now; `optimize report` reads them.",
    "ingest-retro": "Use `optimize report`, which reads the recorded runs.",
    "evolve-memory": "Use `shipwright memory` to review and prune lessons.",
  },
  async run(args, ctx) {
    if (args[0] === "crystallize") {
      return runCrystallizeCommand(args.slice(1), ctx.workspace(), ctx.io);
    }
    return runOptimize(args, ctx.workspace(), {
      out: (line) => ctx.io.out(`${line}\n`),
      err: (line) => ctx.io.err(`${line}\n`),
    });
  },
};
