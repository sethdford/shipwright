import { runIntelligence } from "../../contexts/intelligence";
import type { Command } from "../command";

export const intelligenceCommand: Command = {
  name: "intelligence",
  aliases: [],
  summary: "Issue intelligence analysis, pipeline composition and model recommendation",
  usage:
    "shipwright intelligence <analyze|compose|recommend-model|predict-cost|search-memory|cache-init|help>",
  run(args, ctx) {
    return runIntelligence(args, ctx.workspace(), ctx.io);
  },
};
