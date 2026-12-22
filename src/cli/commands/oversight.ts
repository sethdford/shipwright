/** Thin CLI command for `shipwright oversight`. */
import { runOversight } from "../../contexts/quality";
import type { Command } from "../command";

export const oversightCommand: Command = {
  name: "oversight",
  aliases: [],
  summary: "Multi-persona quality oversight board for PR reviews, quorum config, and history",
  usage: "shipwright oversight <members|config|review|gate|stats|history|help> [args]",
  moreFlags: ["--reject-if <reason>"],
  async run(args, ctx) {
    return runOversight(args, ctx.oversight(), {
      out: (line) => ctx.io.out(`${line}\n`),
      err: (line) => ctx.io.err(`${line}\n`),
    });
  },
};
