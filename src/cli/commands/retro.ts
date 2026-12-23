/** Thin CLI command for `shipwright retro`. */
import { runRetro } from "../../contexts/learning";
import type { Command } from "../command";

export const retroCommand: Command = {
  name: "retro",
  aliases: [],
  summary: "Autonomous sprint retrospective analysis, history, and improvement actions",
  usage: "shipwright retro <summary|actions|history|runs|generate|help> [options]",
  moreFlags: ["--version"],
  async run(args, ctx) {
    return runRetro(args, ctx.retro(), ctx.version, {
      out: (line) => ctx.io.out(`${line}\n`),
      err: (line) => ctx.io.err(`${line}\n`),
    });
  },
};
