/** Thin CLI command for `shipwright spec-check`. */
import { runSpecCheck } from "../../contexts/planning";
import type { Command } from "../command";

export const specCheckCommand: Command = {
  name: "spec-check",
  aliases: [],
  summary: "Pre-code verifier detecting contradictions, ambiguities, and missing criteria in specs",
  usage: "shipwright spec-check [--file PATH | --text TEXT] [--min-score N] [--strict] [--json]",
  moreFlags: ["--emit-properties"],
  async run(args, ctx) {
    return runSpecCheck(args, ctx.files(), {
      out: (line) => ctx.io.out(`${line}\n`),
      err: (line) => ctx.io.err(`${line}\n`),
    });
  },
};
