/** Thin CLI command for `shipwright roi`. */
import { runRoi } from "../../contexts/observability";
import type { Command } from "../command";

export const roiCommand: Command = {
  name: "roi",
  aliases: [],
  summary:
    "Compute per-model cost per merged PR, rework rate, mutation kill score, and routing ROI",
  usage: "shipwright roi [--days N] [--json]",
  moreFlags: ["--period <days>"],
  subcommands: [],
  async run(args, ctx) {
    return runRoi(args, ctx.observability().dora, {
      out: (line) => ctx.io.out(`${line}\n`),
      err: (line) => ctx.io.err(`${line}\n`),
    });
  },
};
