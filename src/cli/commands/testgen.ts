/** Thin CLI command for `shipwright testgen`. */
import { runTestgen } from "../../contexts/quality";
import type { Command } from "../command";

export const testgenCommand: Command = {
  name: "testgen",
  aliases: [],
  summary:
    "Function test coverage analysis, gap detection, threshold policy, and test quality scoring",
  usage: "shipwright testgen <coverage|gaps|quality|threshold|help> [args]",
  moreFlags: ["--version"],
  async run(args, ctx) {
    return runTestgen(args, ctx.testgen(), ctx.version, {
      out: (line) => ctx.io.out(`${line}\n`),
      err: (line) => ctx.io.err(`${line}\n`),
    });
  },
};
