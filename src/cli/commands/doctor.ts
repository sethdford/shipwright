/** Thin CLI command for `shipwright doctor`. */
import { runDoctor } from "../../contexts/platform";
import type { Command } from "../command";

export const doctorCommand: Command = {
  name: "doctor",
  aliases: [],
  summary: "Validate Shipwright prerequisites, installed files, and runtime health",
  usage: "shipwright doctor [--fix|--fix-dry|--intelligence|--skip-platform-scan|--version]",
  subcommands: [],
  async run(args, ctx) {
    return runDoctor(
      args,
      ctx.doctor(),
      {
        out: (line) => ctx.io.out(`${line}\n`),
        err: (line) => ctx.io.err(`${line}\n`),
      },
      ctx.version,
    );
  },
};
