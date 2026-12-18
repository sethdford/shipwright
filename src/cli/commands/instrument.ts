/** Thin CLI command for `shipwright instrument`. */
import { runInstrument } from "../../contexts/observability";
import type { Command } from "../command";

export const instrumentCommand: Command = {
  name: "instrument",
  aliases: [],
  summary: "Record structured pipeline instrumentation runs, stage timings, and metrics",
  usage:
    "shipwright instrument <start|record|stage-start|stage-end|finish|trends|export|help> [options]",
  run(args, ctx) {
    return runInstrument(args, ctx.workspace(), {
      out: (line) => ctx.io.out(`${line}\n`),
      err: (line) => ctx.io.err(`${line}\n`),
    });
  },
};
