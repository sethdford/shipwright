/** Thin CLI command for `shipwright replay`. */
import { runReplay } from "../../contexts/observability";
import type { Command } from "../command";

export const replayCommand: Command = {
  name: "replay",
  aliases: [],
  summary: "Replay recorded pipeline runs, prose narratives, diffs, and Markdown reports",
  usage: "shipwright replay <list|show|narrative|diff|export|compare|help> [args]",
  run(args, ctx) {
    return runReplay(args, ctx.workspace(), {
      out: (line) => ctx.io.out(`${line}\n`),
      err: (line) => ctx.io.err(`${line}\n`),
    });
  },
};
