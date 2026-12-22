/** Thin CLI command for `shipwright mutate`. */
import { runMutate } from "../../contexts/quality";
import type { Command } from "../command";

export const mutateCommand: Command = {
  name: "mutate",
  aliases: [],
  summary: "Run diff-scoped mutation testing to verify test suites catch injected bugs",
  usage:
    "shipwright mutate [--base REF] [--file PATH] [--min-score PCT] [--dry-run] [--json] [-- <test-cmd>]",
  subcommands: [],
  async run(args, ctx) {
    return runMutate(args, ctx.mutation(), {
      out: (line) => ctx.io.out(`${line}\n`),
      err: (line) => ctx.io.err(`${line}\n`),
    });
  },
};
