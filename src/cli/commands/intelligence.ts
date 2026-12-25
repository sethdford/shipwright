import { runIntelligence } from "../../contexts/intelligence";
import type { Command } from "../command";

export const intelligenceCommand: Command = {
  name: "intelligence",
  aliases: [],
  summary: "Issue intelligence analysis and model recommendation",
  usage: "shipwright intelligence <analyze|recommend-model|predict-cost|cache-init|help>",
  needs: {
    analyze: ["<text>"],
    "recommend-model": ["<text>"],
    "predict-cost": ["<text>"],
  },
  notBuilt: {
    compose: "Use `shipwright pipeline list` and `pipeline show <name>`.",
    "search-memory": "Use `shipwright memory search <text>`.",
  },
  run(args, ctx) {
    return runIntelligence(args, ctx.workspace(), ctx.io, ctx.routing);
  },
};
