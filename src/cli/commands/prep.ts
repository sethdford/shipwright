/** Thin CLI command for `shipwright prep`. */
import { runPrep } from "../../contexts/platform";
import type { Command } from "../command";

export const prepCommand: Command = {
  name: "prep",
  aliases: [],
  summary: "Run a repository's own commands in a clean copy and write agent files from what worked",
  usage: "shipwright prep [--check] [--force] [--no-run] [--help]",
  subcommands: ["check", "help"],
  run(args, ctx) {
    const io = {
      out: (line: string) => ctx.io.out(`${line}\n`),
      err: (line: string) => ctx.io.err(`${line}\n`),
    };
    return runPrep(args, ctx.workspace(), io, () => ctx.facts());
  },
};
