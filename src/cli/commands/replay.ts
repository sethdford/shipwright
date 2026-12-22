/** Thin CLI command for `shipwright replay`. */
import { runEffectReplayCli, runReplay } from "../../contexts/observability";
import type { Command } from "../command";

export const replayCommand: Command = {
  name: "replay",
  aliases: [],
  summary:
    "Replay recorded pipeline runs, algebraic effect-kernel time-travel traces, diffs, and reports (v12.0)",
  usage: "shipwright replay <list|show|narrative|diff|export|compare|effect|help> [args]",
  moreFlags: ["--json", "--demo"],
  run(args, ctx) {
    const io = {
      out: (line: string) => ctx.io.out(`${line}\n`),
      err: (line: string) => ctx.io.err(`${line}\n`),
    };
    if (args[0] === "effect") return runEffectReplayCli(args.slice(1), io);
    return runReplay(args, ctx.workspace(), io);
  },
};
