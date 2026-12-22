/** Thin CLI command for `shipwright prep`. */
import { runPrep } from "../../contexts/platform";
import type { Command } from "../command";

export const prepCommand: Command = {
  name: "prep",
  aliases: [],
  summary: "Detect repo stack and generate CLAUDE.md, settings.json, hooks, and Definition of Done",
  usage: "shipwright prep [--check] [--force] [--help]",
  subcommands: ["check", "help"],
  run(args, ctx) {
    return runPrep(args, ctx.workspace(), {
      out: (line) => ctx.io.out(`${line}\n`),
      err: (line) => ctx.io.err(`${line}\n`),
    });
  },
};
