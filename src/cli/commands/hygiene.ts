/** Thin CLI command for `shipwright hygiene`. */
import { runHygiene } from "../../contexts/platform";
import type { Command } from "../command";

export const hygieneCommand: Command = {
  name: "hygiene",
  aliases: [],
  summary: "Repository organization, naming, dead-code, dependency, and platform-refactor audits",
  usage:
    "shipwright hygiene <report|structure|naming|dead-code|dependencies|platform-refactor|help>",
  async run(args, ctx) {
    return runHygiene(args, ctx.hygiene(), {
      out: (line) => ctx.io.out(`${line}\n`),
      err: (line) => ctx.io.err(`${line}\n`),
    });
  },
};
